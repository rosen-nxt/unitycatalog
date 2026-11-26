{{- define "unitycatalog.s3.credentialMode" -}}
{{- $bucket := required "S3 bucketPath is required" .bucketPath -}}
{{- if not (regexMatch `^s3://[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*/?$` $bucket) -}}
{{- fail "S3 bucketPath must be a bucket root" -}}
{{- end -}}
{{- $region := required "S3 region is required" .region -}}
{{- if not (regexMatch `^[a-zA-Z0-9-]+$` $region) -}}
{{- fail "Invalid S3 region" -}}
{{- end -}}
{{- $_ := required "S3 credentialsSecretName is required" .credentialsSecretName -}}
{{- if or (hasKey . "accessKey") (hasKey . "secretKey") (hasKey . "sessionToken") (hasKey . "credentialGenerator") -}}
{{- fail "S3 credentials must use a Secret reference, not inline values or a custom generator" -}}
{{- end -}}
{{- $mode := "aws-sts" -}}
{{- if hasKey . "credentialMode" -}}
{{- $mode = .credentialMode -}}
{{- end -}}
{{- if eq $mode "scoped-sts" -}}
{{- range $key := list "endpoint" "stsEndpoint" -}}
{{- $endpoint := required (printf "S3 %s is required for scoped-sts" $key) (get $ $key) -}}
{{- if not (regexMatch `^https?://([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*|\[[0-9a-fA-F:]+\])(:[0-9]{1,5})?(/[a-zA-Z0-9._~/-]*)?$` $endpoint) -}}
{{- fail (printf "Invalid S3 %s" $key) -}}
{{- end -}}
{{- $authority := regexFind `^https?://[^/]+` $endpoint -}}
{{- $port := regexFind `:[0-9]+$` $authority -}}
{{- if $port -}}
{{- $number := int (trimPrefix ":" $port) -}}
{{- if or (lt $number 1) (gt $number 65535) -}}
{{- fail (printf "Invalid S3 %s port" $key) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- if and (hasKey . "pathStyleAccess") (not (kindIs "bool" .pathStyleAccess)) -}}
{{- fail "S3 pathStyleAccess must be a boolean" -}}
{{- end -}}
{{- if hasKey . "sessionTokenSecretKey" -}}
{{- $key := required "S3 sessionTokenSecretKey cannot be empty" .sessionTokenSecretKey -}}
{{- if not (regexMatch `^[a-zA-Z0-9._-]+$` $key) -}}
{{- fail "Invalid S3 sessionTokenSecretKey" -}}
{{- end -}}
{{- end -}}
{{- else if eq $mode "aws-sts" -}}
{{- $_ := required "AWS S3 mode requires awsRoleArn" .awsRoleArn -}}
{{- if or (hasKey . "endpoint") (hasKey . "stsEndpoint") (hasKey . "pathStyleAccess") (hasKey . "sessionTokenSecretKey") -}}
{{- fail "S3-compatible endpoint and session settings require scoped-sts mode" -}}
{{- end -}}
{{- else -}}
{{- fail "Invalid S3 credentialMode" -}}
{{- end -}}
{{- if and .awsRoleArn (not (regexMatch `^arn:[a-z0-9-]+:iam::([0-9]{12}:)?role/[a-zA-Z0-9+=,.@_/-]+$` .awsRoleArn)) -}}
{{- fail "Invalid S3 awsRoleArn" -}}
{{- end -}}
{{- $mode -}}
{{- end -}}
