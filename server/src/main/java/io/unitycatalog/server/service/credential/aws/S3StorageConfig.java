package io.unitycatalog.server.service.credential.aws;

import lombok.Builder;
import lombok.Getter;
import lombok.ToString;

@Getter
@Builder
@ToString
public class S3StorageConfig {
  private final String bucketPath;
  private final String region;
  private final String endpoint;
  private final Boolean pathStyleAccess;
  private final String credentialMode;
  private final String stsEndpoint;
  private final String awsRoleArn;
  @ToString.Exclude private final String accessKey;
  @ToString.Exclude private final String secretKey;
  @ToString.Exclude private final String sessionToken;
  private final String credentialGenerator;
}
