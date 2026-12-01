// Loop 云同步 + 网页门户（全托管、S3 私有、不开 EC2 端口）
//
//   手机 Loop App ── HTTPS ── HTTP API POST /device/sync（设备令牌，Lambda 自己校验）
//   浏览器 ── CloudFront(OAC) ── 私有 S3 静态页
//      ├── Cognito 托管登录（关闭自助注册）
//      └── HTTP API（JWT）── sync Lambda ── DynamoDB（习惯、打卡记录、设备）
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import { HttpApi, HttpMethod, CorsHttpMethod } from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpJwtAuthorizer } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..');
const COGNITO_DOMAIN_PREFIX = 'valyli-loophabits';

class LoopHabitsStack extends cdk.Stack {
  constructor(scope, id, props) {
    super(scope, id, props);

    const siteBucket = new s3.Bucket(this, 'Site', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      securityHeadersBehavior: {
        contentSecurityPolicy: {
          override: true,
          contentSecurityPolicy: [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self'",
            "img-src 'self' data:",
            `connect-src 'self' https://*.execute-api.${this.region}.amazonaws.com https://*.auth.${this.region}.amazoncognito.com`,
            "frame-ancestors 'none'",
            "base-uri 'none'",
            "form-action 'none'",
          ].join('; '),
        },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.NO_REFERRER, override: true },
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), includeSubdomains: true, override: true },
      },
    });

    const distribution = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'loop-habits',
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        responseHeadersPolicy: securityHeaders,
      },
    });
    const siteUrl = `https://${distribution.distributionDomainName}`;

    // ---------- 登录 ----------
    const userPool = new cognito.UserPool(this, 'Users', {
      selfSignUpEnabled: false,
      signInAliases: { username: true, email: true },
      passwordPolicy: { minLength: 10, requireSymbols: false },   // 自用系统统一密码（10 位）
      mfa: cognito.Mfa.OFF,
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    userPool.addDomain('Domain', { cognitoDomain: { domainPrefix: COGNITO_DOMAIN_PREFIX } });
    const client = userPool.addClient('Web', {
      generateSecret: false,
      authFlows: {},
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
        callbackUrls: [`${siteUrl}/`],
        logoutUrls: [`${siteUrl}/`],
      },
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      refreshTokenValidity: cdk.Duration.days(30),
      preventUserExistenceErrors: true,
    });
    const cognitoDomain = `https://${COGNITO_DOMAIN_PREFIX}.auth.${this.region}.amazoncognito.com`;
    // 本机测试用：只能用 IAM 管理员凭证换令牌（ADMIN_USER_PASSWORD_AUTH），浏览器拿不到
    const adminClient = userPool.addClient('AdminTest', {
      generateSecret: false,
      authFlows: { adminUserPassword: true },
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
      preventUserExistenceErrors: true,
    });

    // ---------- 数据 ----------
    const table = new dynamodb.Table(this, 'Data', {
      partitionKey: { name: 'owner', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'id', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: true },
      timeToLiveAttribute: 'expiresAt',   // AI 记录的对话日志 30 天后自动删
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    table.addGlobalSecondaryIndex({
      indexName: 'bySeq',
      partitionKey: { name: 'owner', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'seq', type: dynamodb.AttributeType.NUMBER },
    });

    // ---------- API ----------
    const api = new HttpApi(this, 'Api', {
      corsPreflight: {
        allowOrigins: [siteUrl],
        allowMethods: [CorsHttpMethod.GET, CorsHttpMethod.POST, CorsHttpMethod.DELETE],
        allowHeaders: ['authorization', 'content-type'],
        maxAge: cdk.Duration.hours(1),
      },
    });
    const fn = new lambda.Function(this, 'SyncFn', {
      runtime: lambda.Runtime.PYTHON_3_13,
      architecture: lambda.Architecture.ARM_64,
      handler: 'api.handler',
      code: lambda.Code.fromAsset(path.join(root, 'lambda'), { exclude: ['__pycache__', '*.pyc'] }),
      memorySize: 512,
      timeout: cdk.Duration.seconds(29),
      environment: { TABLE: table.tableName, API_URL: api.apiEndpoint },
      logGroup: new logs.LogGroup(this, 'SyncLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    table.grantReadWriteData(fn);

    const integration = new HttpLambdaIntegration('SyncInt', fn);
    const authorizer = new HttpJwtAuthorizer('Cognito', userPool.userPoolProviderUrl, { jwtAudience: [client.userPoolClientId, adminClient.userPoolClientId] });
    for (const [routePath, method] of [
      ['/sync', HttpMethod.POST],
      ['/devices', HttpMethod.GET],
      ['/devices', HttpMethod.POST],
      ['/devices/{id}', HttpMethod.DELETE],
    ]) {
      api.addRoutes({ path: routePath, methods: [method], integration, authorizer });
    }
    // AI 记录：一句话 → 建议的打卡记录（Bedrock bedrock-mantle 上的 Claude Opus 5.5；依赖由 scripts/deploy.sh 打包到 .build/ai）
    const aiFn = new lambda.Function(this, 'AiFn', {
      runtime: lambda.Runtime.PYTHON_3_13,
      architecture: lambda.Architecture.ARM_64,
      handler: 'ai.handler',
      code: lambda.Code.fromAsset(path.join(root, '.build', 'ai')),
      memorySize: 2048,   // 加载 SDK 吃 CPU；512 MB 时冷启动第一句要多等十几秒
      timeout: cdk.Duration.seconds(29),
      environment: { TABLE: table.tableName, AI_REGION: 'us-east-1', AI_MODEL: 'anthropic.claude-opus-5-5', AI_FALLBACK_MODEL: 'anthropic.claude-opus-4-8', AI_DAILY_LIMIT: '300' },
      logGroup: new logs.LogGroup(this, 'AiLogs', { retention: logs.RetentionDays.ONE_MONTH, removalPolicy: cdk.RemovalPolicy.DESTROY }),
    });
    table.grantReadWriteData(aiFn);
    aiFn.addToRolePolicy(new iam.PolicyStatement({ actions: ['bedrock-mantle:CreateInference'], resources: ['*'] }));
    // 保温：每 5 分钟叫醒一次（不调模型），免得用户的第一句话碰上冷启动（加载 SDK 要好几秒）
    new events.Rule(this, 'AiWarm', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(5)),
      targets: [new targets.LambdaFunction(aiFn, { event: events.RuleTargetInput.fromObject({ warmup: true }) })],
    });
    const aiInt = new HttpLambdaIntegration('AiInt', aiFn);
    api.addRoutes({ path: '/ai/log', methods: [HttpMethod.POST], integration: aiInt, authorizer });
    api.addRoutes({ path: '/device/ai/log', methods: [HttpMethod.POST], integration: aiInt });   // App：设备令牌，Lambda 里校验

    // App 用设备令牌，Lambda 里校验
    api.addRoutes({ path: '/device/sync', methods: [HttpMethod.POST], integration });
    const stage = api.defaultStage.node.defaultChild;
    stage.defaultRouteSettings = { throttlingRateLimit: 10, throttlingBurstLimit: 20 };

    new s3deploy.BucketDeployment(this, 'DeploySite', {
      destinationBucket: siteBucket,
      sources: [
        s3deploy.Source.asset(path.join(root, 'web')),
        s3deploy.Source.jsonData('config.json', { apiUrl: api.apiEndpoint, cognitoDomain, clientId: client.userPoolClientId }),
      ],
      memoryLimit: 256,
    });

    new cdk.CfnOutput(this, 'SiteUrl', { value: siteUrl });
    new cdk.CfnOutput(this, 'UserPoolId', { value: userPool.userPoolId });
    new cdk.CfnOutput(this, 'ClientId', { value: client.userPoolClientId });
    new cdk.CfnOutput(this, 'AdminTestClientId', { value: adminClient.userPoolClientId });
    new cdk.CfnOutput(this, 'ApiUrl', { value: api.apiEndpoint });
    new cdk.CfnOutput(this, 'TableName', { value: table.tableName });
  }
}

const app = new cdk.App();
new LoopHabitsStack(app, 'LoopHabits', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: 'ap-northeast-1' },
  tags: { project: 'loop-habits', Owner: 'valyli' },
});
