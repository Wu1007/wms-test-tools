const shared = {
  defaultLocation: "Quanzhou",
  shangtongDatabase: "egshop_waimao",
  wmsDatabase: "nsy_wms",
  shangtongImportWaitAttempts: 12,
  credentialPromptOnMissing: false,
};

// Public endpoints and paths to local secret files live here. Secret values must
// remain in the referenced files and must never be committed to this module.
export const environments = {
  test: {
    ...shared,
    id: "test",
    label: "测试环境",
    modeLabel: "真实测试环境",
    allowedLocations: ["Quanzhou", "Guangzhou"],
    executionEnabled: true,
    shangtongBaseUrl: "http://test-xsy.qu-yuanfang.com",
    ssoBaseUrl: "https://test-sso.qu-yuanfang.com",
    shangtongClientId: "xsy-platform-test",
    shangtongAuthMode: "legacy",
    wmsBaseUrl: "https://test-api-erp-gateway.qu-yuanfang.com/wms",
    wmsAuthEnvironment: "test",
    shangtongDbConfigPath: "D:/测试数据/数据库连接文件/test-sqlserver.json",
    wmsDbConfigPath: "D:/测试数据/数据库连接文件/test-erp-db.json",
    credentialPath: "D:/测试数据/shangtong-login.credential.xml",
    cookiePath: "D:/测试数据/cookie.txt",
    credentialPromptOnMissing: true,
  },
  project2: {
    ...shared,
    id: "project2",
    label: "Project2 环境",
    modeLabel: "Project2 泉州环境",
    allowedLocations: ["Quanzhou"],
    executionEnabled: true,
    setupMessage: "Project2 使用独立的本机数据库配置；执行时通过登录弹窗认证商通。",
    shangtongDatabase: "project2",
    shangtongBaseUrl: "http://project2-xsy.dearlovertech.com",
    ssoBaseUrl: "http://project2-sso.dearlovertech.com",
    shangtongClientId: "xsy-platform-sit",
    shangtongAuthMode: "legacy",
    credentialPromptOnMissing: true,
    // Project2 processes import files asynchronously and needs more than the
    // test environment's short polling window before the trade is queryable.
    shangtongImportWaitAttempts: 60,
    wmsBaseUrl: "http://project2-api-erp-gateway.dearlovertech.com/wms",
    wmsAuthEnvironment: "project2",
    shangtongDbConfigPath: "D:/wms/shangtong-wms-tool/data/secrets/project2-sqlserver.json",
    wmsDbConfigPath: "D:/wms/shangtong-wms-tool/data/secrets/project2-erp-db.json",
    credentialPath: "D:/wms/shangtong-wms-tool/data/secrets/project2-shangtong-login.credential.xml",
    cookiePath: "D:/wms/shangtong-wms-tool/data/secrets/project2-cookie.txt",
  },
};

export function getEnvironment(id) {
  return environments[id] || environments.test;
}

export function publicEnvironment(environment) {
  const { id, label, modeLabel, defaultLocation, allowedLocations, executionEnabled, setupMessage, credentialPromptOnMissing } = environment;
  return { id, label, modeLabel, defaultLocation, allowedLocations, executionEnabled, credentialPromptOnMissing, setupMessage: setupMessage || "" };
}
