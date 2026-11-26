package io.unitycatalog.server.service.credential.aws;

import io.unitycatalog.server.service.credential.CredentialContext;
import software.amazon.awssdk.services.sts.model.Credentials;

/** Fixed test fixtures; never packaged with the server. */
public class TestingAwsCredentialGenerator implements AwsCredentialGenerator {
  @Override
  public Credentials generate(CredentialContext context) {
    return Credentials.builder()
        .accessKeyId("accessKey0")
        .secretAccessKey("secretKey0")
        .sessionToken("sessionToken0")
        .build();
  }
}
