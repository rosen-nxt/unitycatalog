package io.unitycatalog.server.service.credential.aws;

import io.unitycatalog.server.exception.BaseException;
import io.unitycatalog.server.exception.ErrorCode;
import io.unitycatalog.server.model.AwsIamRoleResponse;
import io.unitycatalog.server.persist.dao.CredentialDAO;
import io.unitycatalog.server.service.credential.CredentialContext;
import java.net.URI;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.AwsCredentialsProvider;
import software.amazon.awssdk.auth.credentials.AwsSessionCredentials;
import software.amazon.awssdk.auth.credentials.DefaultCredentialsProvider;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.exception.SdkClientException;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.regions.providers.DefaultAwsRegionProviderChain;
import software.amazon.awssdk.services.sts.StsClient;
import software.amazon.awssdk.services.sts.StsClientBuilder;
import software.amazon.awssdk.services.sts.model.AssumeRoleRequest;
import software.amazon.awssdk.services.sts.model.Credentials;

/**
 * Generates credentials based on the provided {@link CredentialContext}.
 *
 * <p>Currently supported implementations include:
 *
 * <ul>
 *   <li>{@link StsAwsCredentialGenerator}: retrieves temporary, expiring credentials from AWS STS.
 * </ul>
 *
 * <p>Test scenarios can provide custom {@link AwsCredentialGenerator} implementations. For example,
 * a time-based generator can be used in end-to-end tests to validate credential renewal behavior.
 */
public interface AwsCredentialGenerator {
  Credentials generate(CredentialContext ctx);

  class StsAwsCredentialGenerator implements AwsCredentialGenerator {
    private final StsClient stsClient;
    // This is the role ARN to assume for the per-bucket config. Otherwise, the CredentialContext
    // contains a CredentialDAO and it will assume the role ARN in CredentialDAO instead.
    private final String staticAwsRoleArn;
    private final boolean scopedSts;
    // Same region the STS client uses; used when the assumed role ARN does not carry a partition.
    private final Region awsRegion;

    public StsAwsCredentialGenerator(StsClientBuilder builder, S3StorageConfig config) {
      // Get STS region
      Region region;
      if (config.getRegion() != null && !config.getRegion().isEmpty()) {
        region = Region.of(config.getRegion());
      } else {
        try {
          region = DefaultAwsRegionProviderChain.builder().build().getRegion();
        } catch (SdkClientException e) {
          region = Region.AWS_GLOBAL;
        }
      }

      AwsCredentialsProvider credentialsProvider;
      if (config.getAccessKey() != null && !config.getAccessKey().isEmpty()) {
        // Build STS client using keys if they are specified in the config.
        credentialsProvider =
            StaticCredentialsProvider.create(
                config.getSessionToken() == null || config.getSessionToken().isEmpty()
                    ? AwsBasicCredentials.create(config.getAccessKey(), config.getSecretKey())
                    : AwsSessionCredentials.create(
                        config.getAccessKey(), config.getSecretKey(), config.getSessionToken()));
      } else {
        // Otherwise just defer to DefaultCredentialsProvider
        credentialsProvider = DefaultCredentialsProvider.create();
      }

      if (config.getStsEndpoint() != null) {
        builder.endpointOverride(URI.create(config.getStsEndpoint()));
      }
      this.stsClient = builder.region(region).credentialsProvider(credentialsProvider).build();
      this.staticAwsRoleArn = config.getAwsRoleArn();
      this.awsRegion = region;
      this.scopedSts = "scoped-sts".equals(config.getCredentialMode());
    }

    @Override
    public Credentials generate(CredentialContext ctx) {
      Optional<AwsIamRoleResponse> awsIamRole =
          ctx.getCredentialDAO().map(CredentialDAO::getAwsIamRoleResponse);
      // Assume the role along with the externalId specified in CredentialDAO. If there's no
      // CredentialDAO, assume staticAwsRoleArn from the per-bucket config.
      String roleArn = awsIamRole.map(AwsIamRoleResponse::getRoleArn).orElse(staticAwsRoleArn);
      if (roleArn == null || roleArn.isBlank()) {
        throw new BaseException(ErrorCode.FAILED_PRECONDITION, "S3 storage role is required.");
      }
      // externalId is only from CredentialDAO. Per-bucket config does not need it.
      Optional<String> externalId = awsIamRole.map(AwsIamRoleResponse::getExternalId);

      String awsPolicy =
          AwsPolicyGenerator.generatePolicy(
              ctx.getPrivileges(), ctx.getLocations(), roleArn, awsRegion);
      String roleSessionName = "uc-%s".formatted(UUID.randomUUID());

      AssumeRoleRequest.Builder roleRequestBuilder =
          AssumeRoleRequest.builder()
              .roleArn(roleArn)
              .policy(awsPolicy)
              .roleSessionName(roleSessionName)
              .durationSeconds((int) Duration.ofHours(1).toSeconds());
      externalId.ifPresent(roleRequestBuilder::externalId);

      Credentials credentials = stsClient.assumeRole(roleRequestBuilder.build()).credentials();
      Instant now = Instant.now();
      if (scopedSts
          && (credentials == null
              || credentials.expiration() == null
              || !credentials.expiration().isAfter(now)
              || credentials.expiration().isAfter(now.plusSeconds(3660))
              || credentials.accessKeyId() == null
              || credentials.accessKeyId().isBlank()
              || credentials.secretAccessKey() == null
              || credentials.secretAccessKey().isBlank()
              || credentials.sessionToken() == null
              || credentials.sessionToken().isBlank())) {
        throw new BaseException(
            ErrorCode.FAILED_PRECONDITION, "S3 STS did not return valid expiring credentials.");
      }
      return credentials;
    }
  }
}
