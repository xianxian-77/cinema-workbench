// The compact artwork view opens the prompt on demand. Wide windows keep the two panes side by side.
export function imagePromptPanel(panel, {hasImage, expanded, onExpand}) {
  const header = document.createElement('header');
  const title = document.createElement('h4');
  const caption = document.createElement('span');
  const tools = document.createElement('div');
  const body = document.createElement('div');
  title.className = 'asset-prompt-heading';
  caption.textContent = '图片提示词';
  title.append(caption);
  body.id = 'asset-image-prompt-body';
  body.className = 'asset-prompt-body';
  panel.classList.add('asset-prompt-panel');
  if (hasImage) {
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'asset-prompt-disclosure';
    toggle.textContent = caption.textContent;
    toggle.setAttribute('aria-controls', body.id);
    const update = open => {
      toggle.setAttribute('aria-expanded', String(open));
      panel.dataset.compactOpen = String(open);
    };
    update(expanded);
    toggle.onclick = () => {
      const open = panel.dataset.compactOpen !== 'true';
      update(open);
      onExpand(open);
    };
    title.append(toggle);
  }
  header.append(title, tools);
  panel.append(header, body);
  return {body, tools};
}
