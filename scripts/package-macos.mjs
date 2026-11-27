import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {packageMac} from './package-orchestrator.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arguments_ = process.argv.slice(2);
const pkgOnly=arguments_.length===1&&arguments_[0]==='--pkg-only';
if (!pkgOnly&&arguments_.length && (arguments_.length !== 2 || arguments_[0] !== '--config' || !path.isAbsolute(arguments_[1]))) throw new Error('用法：node scripts/package-macos.mjs [--pkg-only | --config /绝对路径]');
const metadata = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const configuration = pkgOnly ? {
  ...metadata.build,
  directories:{...metadata.build.directories,output:'release/pkg'},
  mac:{...metadata.build.mac,target:['pkg']},
  pkg:{...metadata.build.pkg,isRelocatable:false},
  extraResources:metadata.build.extraResources.map(resource=>resource.from==='resources'
    ? {...resource,filter:[...resource.filter,'!project-seed{,/**/*}']}:resource),
} : arguments_[1] ? JSON.parse(await readFile(arguments_[1], 'utf8')) : metadata.build;
const buildDirectory = configuration.extraMetadata?.main?.split('/')[0] || 'dist';
const {application}=await packageMac({root, configuration, buildDirectory});
if(pkgOnly){
  const checkPackage=createRequire(import.meta.url)('./check-package.cjs');
  await checkPackage({studioResourcesDir:path.join(application,'Contents','Resources','studio')});
}
