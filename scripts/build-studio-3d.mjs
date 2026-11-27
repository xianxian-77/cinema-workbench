import path from 'node:path';
import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {build} from 'esbuild';

export async function buildStudio3D(root, output) {
  const source = path.join(root, 'studio-3d');
  const destination = path.join(root, output, 'studio-3d');
  await mkdir(destination, {recursive: true});
  const bundle = (entry, name, options = {}) => build({
    entryPoints: [path.join(source, 'src', entry)],
    outfile: path.join(destination, name),
    bundle: true, minify: true, format: 'iife', target: 'es2022',
    jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'},
    legalComments: 'eof', ...options,
  });
  const pdf = await bundle('pdf-entry.js', 'pdf-reader.min.js', {
    write: false, format: 'esm', define: {'import.meta.url': 'document.baseURI'},
  });
  await Promise.all([
    bundle('main.js', 'studio.min.js'),
    bundle('workspace-entry.jsx', 'workspace-panels.min.js', {globalName: 'InkWorkspace'}),
    bundle('video-feedback-entry.jsx', 'video-feedback.min.js', {globalName: 'InkVideoFeedback'}),
    writeFile(path.join(destination, 'pdf-reader.min.js'), 'globalThis.studioPdfReady=(async()=>{' + pdf.outputFiles[0].text + '})();'),
    cp(path.join(root, 'src/renderer/production/generation-motion.css'), path.join(destination, 'generation-motion.css')),
    ...['index.html','studio.css','workstation-ui.css','control-feedback.css','scrollbars.css','edit-controls.css','manuscript.css','script-parameters.css','script-reference-window.css','asset-workspace.css','asset-create.css','asset-image-tools.css','video-workspace.css','生成动效.html','images','flat','THREE-LICENSE.txt','PDFJS-LICENSE.txt']
      .map(file => cp(path.join(source, file), path.join(destination, file), {recursive: true})),
  ]);
  // A classic script supplies the demo stills to file:// previews without a network request.
  const images = {};
  for (const name of ['bottle', 'keeper', 'lighthouse', 'mist']) {
    images[name] = (await readFile(path.join(source, 'images', name + '.jpg'))).toString('base64');
  }
  await writeFile(path.join(destination, 'images', 'pictures.js'), 'window.studioExamplePictures=' + JSON.stringify(images) + ';');
}
