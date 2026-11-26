import { expect, test } from "bun:test";
import { resolve } from "node:path";

const chart = resolve(import.meta.dir, "..");
function render(values: Record<string, unknown> = {}) {
  const result = Bun.spawnSync(
    [
      "helm",
      "template",
      "test",
      chart,
      "--set",
      "server.jwtKeypairSecret.create=false",
      "-f",
      "-",
    ],
    { stdin: Buffer.from(JSON.stringify(values)) },
  );
  expect(result.exitCode).toBe(0);
  return result.stdout
    .toString()
    .split(/^---\s*$/m)
    .filter((part) => part.trim())
    .map((part) => Bun.YAML.parse(part) as any);
}
function ui(documents: any[]) {
  return documents.find(
    (doc) =>
      doc.kind === "Deployment" &&
      doc.spec.template.spec.containers[0].name === "ui",
  ).spec.template.spec.containers[0];
}

test("default and explicitly disabled auth use bun and disable all browser providers", () => {
  for (const values of [{}, { auth: { enabled: false, provider: "oidc" } }]) {
    const container = ui(render(values));
    expect(container.command.join("\n")).toContain("bun run start");
    expect(container.command.join("\n")).not.toContain("yarn");
    for (const provider of ["GOOGLE", "OKTA", "KEYCLOAK", "OIDC"]) {
      expect(
        container.env.find(
          (entry: any) => entry.name === `REACT_APP_${provider}_AUTH_ENABLED`,
        ).value,
      ).toBe("false");
    }
  }
});

test("OIDC values are quoted, client ID uses a secret reference, allowlists are preserved", () => {
  const issuer = "https://login.microsoftonline.com/tenant/v2.0";
  const values = {
    auth: {
      enabled: true,
      provider: "oidc",
      clientSecretName: "oidc-client",
      oidcIssuer: issuer,
      oidcRedirectUri: "http://localhost:3000/login/callback",
      oidcScopes: "openid profile email",
      oidcProviderName: 'SSO "quoted" name',
      allowedIssuers: issuer,
      audiences: "spa-client-id",
    },
  };
  const documents = render(values);
  const container = ui(documents);
  const env = Object.fromEntries(
    container.env.map((entry: any) => [entry.name, entry]),
  );
  expect(env.REACT_APP_OIDC_AUTH_ENABLED.value).toBe("true");
  expect(env.REACT_APP_OIDC_ISSUER.value).toBe(issuer);
  expect(env.REACT_APP_OIDC_REDIRECT_URI.value).toBe(
    values.auth.oidcRedirectUri,
  );
  expect(env.REACT_APP_OIDC_SCOPES.value).toBe(values.auth.oidcScopes);
  expect(env.REACT_APP_OIDC_PROVIDER_NAME.value).toBe(
    values.auth.oidcProviderName,
  );
  expect(env.REACT_APP_OIDC_CLIENT_ID.valueFrom.secretKeyRef).toEqual({
    name: "oidc-client",
    key: "clientId",
  });
  expect(JSON.stringify(container)).not.toContain("clientSecret");
  const config = documents.find((doc) => doc.kind === "ConfigMap").data[
    "server.properties.template"
  ];
  expect(config).toContain(`server.allowed-issuers=${issuer}`);
  expect(config).toContain("server.audiences=spa-client-id");
});

test.each(["google", "okta", "keycloak"])(
  "existing provider %s retains its flag and client ID",
  (provider) => {
    const container = ui(
      render({
        auth: { enabled: true, provider, clientSecretName: "existing-client" },
      }),
    );
    expect(
      container.env.find(
        (entry: any) =>
          entry.name === `REACT_APP_${provider.toUpperCase()}_AUTH_ENABLED`,
      ).value,
    ).toBe("true");
    expect(
      container.env.find(
        (entry: any) => entry.name === "REACT_APP_OIDC_AUTH_ENABLED",
      ).value,
    ).toBe("false");
  },
);

test("disabled API proxy renders a valid package configuration", () => {
  const container = ui(render({ ui: { proxyApiRequests: false } }));
  expect(container.command.join("\n")).toContain("del(.proxy)");
});

function server(documents: any[]) {
  return documents.find(
    (doc) =>
      doc.kind === "Deployment" &&
      doc.spec.template.spec.containers[0].name === "server",
  );
}

test("server resources render independently of UI resources", () => {
  const uiResources = {
    requests: { cpu: "250m", memory: "1500Mi" },
    limits: { cpu: "1", memory: "3000Mi" },
  };
  for (const resources of [
    {
      requests: { cpu: "100m", memory: "256Mi" },
      limits: { cpu: "1", memory: "1024Mi" },
    },
    { requests: { cpu: "200m", memory: "512Mi" } },
    { limits: { cpu: "2", memory: "2Gi" } },
  ]) {
    const documents = render({
      server: { deployment: { resources } },
      ui: { deployment: { resources: uiResources } },
    });
    const podSpec = server(documents).spec.template.spec;
    expect(podSpec.containers[0].resources).toEqual(resources);
    expect(ui(documents).resources).toEqual(uiResources);
    expect(podSpec.initContainers[0]).not.toHaveProperty("resources");
  }
});

test("server resources remain omitted when unset or empty", () => {
  for (const values of [{}, { server: { deployment: { resources: {} } } }]) {
    const podSpec = server(render(values)).spec.template.spec;
    expect(podSpec.containers[0]).not.toHaveProperty("resources");
  }
});

test("workload identity permits explicit accounts without secret substitution", () => {
  const documents = render({
    storage: {
      credentials: {
        adls: [
          { storageAccountName: "workload", authMode: "workload-identity" },
          {
            storageAccountName: "secondaccount",
            authMode: "workload-identity",
          },
        ],
      },
    },
    serviceAccount: {
      create: true,
      annotations: {
        "azure.workload.identity/client-id": "identity-client-id",
      },
    },
    server: {
      deployment: { extraPodLabels: { "azure.workload.identity/use": "true" } },
    },
  });
  const config = documents.find((doc) => doc.kind === "ConfigMap").data[
    "server.properties.template"
  ];
  expect(config).toContain("adls.storageAccountName.0=workload");
  expect(config).toContain("adls.storageAccountName.1=secondaccount");
  expect(config).toContain("adls.authMode.0=workload-identity");
  expect(config).toContain("adls.authMode.1=workload-identity");
  for (const field of ["tenantId", "clientId", "clientSecret"]) {
    expect(config).not.toContain(`adls.${field}`);
  }
  expect(config).not.toContain("${ADLS_");
  expect(JSON.stringify(server(documents))).not.toContain("ADLS_");
  expect(
    server(documents).spec.template.metadata.labels[
      "azure.workload.identity/use"
    ],
  ).toBe("true");
  const account = documents.find((doc) => doc.kind === "ServiceAccount");
  expect(
    account.metadata.annotations["azure.workload.identity/client-id"],
  ).toBe("identity-client-id");
});

test.each([undefined, "client-secret"])(
  "legacy mode %s and mixed accounts retain secret references",
  (authMode) => {
    const legacy: Record<string, string> = {
      storageAccountName: "legacy",
      credentialsSecretName: "legacy-secret",
    };
    if (authMode !== undefined) legacy.authMode = authMode;
    const documents = render({
      storage: {
        credentials: {
          adls: [
            { storageAccountName: "workload", authMode: "workload-identity" },
            legacy,
          ],
        },
      },
    });
    const config = documents.find((doc) => doc.kind === "ConfigMap").data[
      "server.properties.template"
    ];
    expect(config).toContain("adls.authMode.0=workload-identity");
    expect(config).not.toContain("adls.clientSecret.0");
    expect(config).toContain("adls.clientSecret.1=${ADLS_CLIENT_SECRET_1}");
    const env = server(documents).spec.template.spec.initContainers[0].env;
    const adlsEnv = env.filter((entry: any) => entry.name.startsWith("ADLS_"));
    expect(adlsEnv).toHaveLength(3);
    for (const [name, key] of [
      ["TENANT_ID", "tenantId"],
      ["CLIENT_ID", "clientId"],
      ["CLIENT_SECRET", "clientSecret"],
    ]) {
      expect(
        adlsEnv.find((entry: any) => entry.name === `ADLS_${name}_1`).valueFrom
          .secretKeyRef,
      ).toEqual({ name: "legacy-secret", key });
    }
  },
);

test("invalid and ambiguous ADLS values fail chart rendering safely", () => {
  const workload = {
    storageAccountName: "workload",
    authMode: "workload-identity",
  };
  const cases: [Record<string, unknown>[], string][] = [
    [[{ authMode: "workload-identity" }], "storageAccountName is required"],
    [
      [{ ...workload, storageAccountName: " " }],
      "Invalid ADLS storageAccountName",
    ],
    [
      [{ ...workload, authMode: "default" }],
      "Invalid ADLS authentication mode",
    ],
    [[{ ...workload, authMode: "" }], "Invalid ADLS authentication mode"],
    [[{ storageAccountName: "legacy" }], "requires credentialsSecretName"],
    [[workload, workload], "Duplicate ADLS"],
  ];
  for (const key of [
    "credentialsSecretName",
    "tenantId",
    "clientId",
    "clientSecret",
    "credentialGenerator",
    "testMode",
  ]) {
    cases.push([
      [{ ...workload, [key]: key === "testMode" ? true : "sensitive-value" }],
      "cannot use",
    ]);
  }
  for (const [adls, message] of cases) {
    const result = Bun.spawnSync(
      [
        "helm",
        "template",
        "test",
        chart,
        "--set",
        "server.jwtKeypairSecret.create=false",
        "-f",
        "-",
      ],
      {
        stdin: Buffer.from(
          JSON.stringify({ storage: { credentials: { adls } } }),
        ),
      },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain(message);
    expect(result.stderr.toString()).not.toContain("sensitive-value");
  }
});

test("scoped STS renders endpoints and optional credentials only as Secret references", () => {
  const documents = render({
    storage: {
      credentials: {
        s3: [
          {
            bucketPath: "s3://aws-bucket",
            region: "us-east-1",
            credentialMode: "aws-sts",
            awsRoleArn: "arn:aws:iam::123456789012:role/data",
            credentialsSecretName: "aws-secret",
          },
          {
            bucketPath: "s3://compatible-bucket/",
            region: "us-east-1",
            credentialMode: "scoped-sts",
            endpoint: "https://s3.example.test:9000",
            stsEndpoint: "https://sts.example.test:9001",
            pathStyleAccess: true,
            credentialsSecretName: "compatible-secret",
            sessionTokenSecretKey: "token",
          },
          {
            bucketPath: "s3://second-bucket",
            region: "us-east-1",
            credentialMode: "scoped-sts",
            endpoint: "https://s3.example.test",
            stsEndpoint: "https://sts.example.test",
            pathStyleAccess: false,
            awsRoleArn: "arn:aws:iam::123456789012:role/storage",
            credentialsSecretName: "second-secret",
          },
        ],
      },
    },
  });
  const config = documents.find((doc) => doc.kind === "ConfigMap").data[
    "server.properties.template"
  ];
  expect(config).toContain(
    "s3.awsRoleArn.0=arn:aws:iam::123456789012:role/data",
  );
  expect(config).not.toContain("s3.credentialMode.0=");
  expect(config).toContain("s3.credentialMode.1=scoped-sts");
  expect(config).toContain("s3.endpoint.1=https://s3.example.test:9000");
  expect(config).toContain("s3.stsEndpoint.1=https://sts.example.test:9001");
  expect(config).toContain("s3.pathStyleAccess.1=true");
  expect(config).toContain("s3.pathStyleAccess.2=false");
  expect(config).not.toContain("s3.awsRoleArn.1=");
  expect(config).toContain(
    "s3.awsRoleArn.2=arn:aws:iam::123456789012:role/storage",
  );
  expect(config).toContain("s3.sessionToken.1=${S3_SESSION_TOKEN_1}");
  expect(config).not.toContain("s3.sessionToken.2=");

  const env = server(documents).spec.template.spec.initContainers[0].env;
  for (const [index, secret] of [
    [0, "aws-secret"],
    [1, "compatible-secret"],
    [2, "second-secret"],
  ]) {
    for (const [name, key] of [
      ["ACCESS_KEY", "accessKey"],
      ["SECRET_KEY", "secretKey"],
    ]) {
      expect(
        env.find((entry: any) => entry.name === `S3_${name}_${index}`).valueFrom
          .secretKeyRef,
      ).toEqual({ name: secret, key });
    }
  }
  expect(
    env.find((entry: any) => entry.name === "S3_SESSION_TOKEN_1").valueFrom
      .secretKeyRef,
  ).toEqual({ name: "compatible-secret", key: "token" });
  expect(
    env.find((entry: any) => entry.name === "S3_SESSION_TOKEN_2"),
  ).toBeUndefined();
});

test("omitted S3 mode keeps the legacy AWS role configuration", () => {
  const documents = render({
    storage: {
      credentials: {
        s3: [
          {
            bucketPath: "s3://aws-bucket",
            region: "us-east-1",
            awsRoleArn: "arn:aws:iam::123456789012:role/data",
            credentialsSecretName: "aws-secret",
          },
        ],
      },
    },
  });
  const config = documents.find((doc) => doc.kind === "ConfigMap").data[
    "server.properties.template"
  ];
  expect(config).toContain("s3.awsRoleArn.0=arn:aws:iam::123456789012:role/data");
  expect(config).not.toContain("s3.credentialMode.0=");
  expect(config).not.toContain("s3.stsEndpoint.0=");
});

test("invalid S3 modes, endpoints and inline secrets fail rendering without leaking values", () => {
  const scoped = {
    bucketPath: "s3://bucket",
    region: "us-east-1",
    credentialMode: "scoped-sts",
    endpoint: "https://s3.example.test",
    stsEndpoint: "https://sts.example.test",
    credentialsSecretName: "source-secret",
  };
  const cases: [Record<string, unknown>[], string][] = [
    [
      [{ ...scoped, bucketPath: "s3://bucket/prefix" }],
      "bucketPath must be a bucket root",
    ],
    [[{ ...scoped, credentialMode: "static" }], "Invalid S3 credentialMode"],
    [
      [{ ...scoped, endpoint: "http://sensitive-value@example.test" }],
      "Invalid S3 endpoint",
    ],
    [
      [{ ...scoped, stsEndpoint: "https://example.test/?sensitive-value" }],
      "Invalid S3 stsEndpoint",
    ],
    [
      [{ ...scoped, endpoint: "https://example.test:99999" }],
      "Invalid S3 endpoint port",
    ],
    [
      [{ ...scoped, endpoint: "https://example.test/$S3_SECRET_KEY_0" }],
      "Invalid S3 endpoint",
    ],
    [[{ ...scoped, endpoint: "https://..." }], "Invalid S3 endpoint"],
    [[{ ...scoped, endpoint: "https://example.test/%gh" }], "Invalid S3 endpoint"],
    [[{ ...scoped, stsEndpoint: "" }], "stsEndpoint is required"],
    [
      [{ ...scoped, region: "us-east-1\nsensitive-value" }],
      "Invalid S3 region",
    ],
    [[{ ...scoped, pathStyleAccess: "true" }], "must be a boolean"],
    [
      [{ ...scoped, sessionTokenSecretKey: "" }],
      "sessionTokenSecretKey cannot be empty",
    ],
    [
      [{ ...scoped, sessionTokenSecretKey: "not/a/key" }],
      "Invalid S3 sessionTokenSecretKey",
    ],
    [[{ ...scoped, credentialsSecretName: "" }], "credentialsSecretName is required"],
    [[scoped, { ...scoped, bucketPath: "s3://bucket/" }], "Duplicate S3 bucket"],
    [[scoped, { ...scoped, bucketPath: "s3://BUCKET" }], "Duplicate S3 bucket"],
    [
      [{ bucketPath: "s3://bucket", region: "us-east-1", credentialsSecretName: "x" }],
      "requires awsRoleArn",
    ],
    [
      [{ ...scoped, credentialMode: "aws-sts", awsRoleArn: "role" }],
      "require scoped-sts",
    ],
  ];
  for (const key of [
    "accessKey",
    "secretKey",
    "sessionToken",
    "credentialGenerator",
  ]) {
    cases.push([
      [{ ...scoped, [key]: "sensitive-value" }],
      "must use a Secret reference",
    ]);
  }
  for (const [s3, message] of cases) {
    const result = Bun.spawnSync(
      [
        "helm",
        "template",
        "test",
        chart,
        "--set",
        "server.jwtKeypairSecret.create=false",
        "-f",
        "-",
      ],
      { stdin: Buffer.from(JSON.stringify({ storage: { credentials: { s3 } } })) },
    );
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr.toString()).toContain(message);
    expect(result.stderr.toString()).not.toContain("sensitive-value");
  }
});
