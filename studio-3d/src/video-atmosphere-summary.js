import {desktopCall} from './production-link.js';
import {isVideoFrame} from './atmosphere-gallery.js';

export function atmosphereSummary(assets, savedRevision, projectId, draft, onExpand) {
  const head = document.createElement('header');
  head.className = 'video-atmosphere-head';
  const title = document.createElement('h3');
  title.textContent = '氛围参考';
  const used = document.createElement('span');
  used.className = 'video-atmosphere-used';
  for (const asset of assets.slice(0, 3)) {
    const mini = document.createElement('span');
    mini.className = 'video-atmosphere-mini';
    const revision = asset.revisions?.find(item => item.id === savedRevision(asset));
    const name = (isVideoFrame(asset) ? '视频帧 ' : '') + (asset.name || '氛围参考');
    mini.title = revision ? `${name} · V${revision.number}` : name;
    const unavailable = () => {
      mini.textContent = '—';
      mini.title += ' · 图片不可用';
    };
    if (revision?.imagePath) {
      const image = document.createElement('img');
      image.alt = mini.title;
      image.onerror = unavailable;
      mini.append(image);
      void desktopCall('production.asset', {projectId, path: revision.imagePath})
        .then(url => { if (mini.isConnected) image.src = url; }).catch(unavailable);
    } else unavailable();
    used.append(mini);
  }
  const count = document.createElement('small');
  count.className = 'video-atmosphere-count';
  const setPending = pending => {
    count.textContent = (assets.length ? `已用 ${assets.length} 张` : '未使用') + (pending ? ' · 待应用' : '');
  };
  const body = document.createElement('div');
  body.id = 'video-atmosphere-' + crypto.randomUUID();
  body.className = 'video-atmosphere-body';
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'video-atmosphere-toggle';
  toggle.setAttribute('aria-controls', body.id);
  function sync() {
    body.hidden = !draft.expanded;
    toggle.textContent = draft.expanded ? '收起' : '展开';
    toggle.setAttribute('aria-label', toggle.textContent + '氛围参考');
    toggle.setAttribute('aria-expanded', String(!body.hidden));
  }
  toggle.onclick = () => {
    draft.expanded = !draft.expanded;
    sync();
    if (draft.expanded) onExpand();
  };
  sync();
  head.append(title, used, count, toggle);
  return {head, body, setPending};
}
