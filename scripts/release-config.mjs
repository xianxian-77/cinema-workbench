import {packageBuildConfiguration} from './build-contract.mjs';
export function releaseConfiguration(metadata, environment) {
  const required = ['STUDIO_RELEASE_VERSION', 'CSC_NAME', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];
  const missing = required.filter(name => !environment[name]?.trim());
  if (missing.length) throw new Error(`正式发行缺少配置：${missing.join('、')}。未开始打包或公证。`);
  if (!/^\d+\.\d+\.\d+$/.test(environment.STUDIO_RELEASE_VERSION)) throw new Error('正式发行版本须为明确的三段版本号');
  if (!/^[A-Z0-9]{10}$/.test(environment.APPLE_TEAM_ID)) throw new Error('Apple Team ID 格式无效');
  if (!environment.CSC_NAME.startsWith('Developer ID Application:') || !environment.CSC_NAME.endsWith(`(${environment.APPLE_TEAM_ID})`)) throw new Error('签名身份必须是同一团队的 Developer ID Application 证书');
  return {
    ...packageBuildConfiguration(metadata.build, 'release'),
    forceCodeSigning: true,
    publish: null,
    extraMetadata: {...packageBuildConfiguration(metadata.build, 'release').extraMetadata, version: environment.STUDIO_RELEASE_VERSION},
    directories: {...metadata.build.directories, output: 'release/production'},
    mac: {...metadata.build.mac, target: ['dmg', 'zip'], identity: environment.CSC_NAME, hardenedRuntime: true, notarize: true},
  };
}
