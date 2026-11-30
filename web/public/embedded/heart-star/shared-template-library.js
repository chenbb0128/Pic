(() => {
  'use strict';
  const path = '/shared-templates';
  const detailPath = item => `${path}/${encodeURIComponent(item.id)}`;
  const imageURL = (item, name) => `/api/v1${detailPath(item)}/${name}?version=${item.version}`;

  function mount({ capture, open, current, updated, report }) {
    const client = HeartStarCloud.createClient();
    const entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'btn cloud-entry';
    entry.textContent = '网页与 PC 共用模板';
    entry.setAttribute('aria-haspopup', 'dialog');
    document.querySelector('.preview-tools').append(entry);

    const dialog = document.createElement('dialog');
    dialog.className = 'cloud-dialog';
    dialog.setAttribute('aria-labelledby', 'sharedTemplateTitle');
    dialog.innerHTML = `<div class="cloud-head"><h2 id="sharedTemplateTitle">网页与 PC 共用模板</h2>
      <button type="button" class="btn" data-close aria-label="关闭">×</button></div>
      <p class="cloud-status" role="status" aria-live="polite"></p>
      <form class="cloud-login" hidden><label>工具访问密码<input name="password" type="password" required autocomplete="current-password"></label>
      <button class="btn primary" type="submit">验证并继续</button></form>
      <section class="cloud-content">
        <form data-save-form>
          <label class="cloud-name">模板名称<input name="title" maxlength="80" required></label>
          <label class="cloud-name">新模板编号<input name="code" maxlength="12" placeholder="例如 A14"></label>
          <div class="cloud-actions"><button type="submit" class="btn primary">存为共用模板</button>
          <button type="button" class="btn" data-update>更新当前模板</button><button type="button" class="btn" data-refresh>刷新模板</button></div>
        </form>
        <div class="cloud-list"></div>
      </section>`;
    document.body.append(dialog);
    const find = selector => dialog.querySelector(selector);
    const login = find('.cloud-login'), content = find('.cloud-content'), list = find('.cloud-list');
    const form = find('[data-save-form]'), title = form.elements.title, code = form.elements.code;
    let busy = false, suggestedCode = 'A14';

    function status(message, error = false) {
      const line = find('.cloud-status');
      line.textContent = message;
      line.classList.toggle('error', error);
    }

    async function perform(action) {
      if (busy) return;
      busy = true;
      const controls = [...dialog.querySelectorAll('button,input')].filter(control => !control.disabled);
      controls.forEach(control => control.disabled = true);
      status('正在处理…');
      try { await action(); }
      catch (error) {
        if (error.status === 401) { login.hidden = false; content.hidden = true; }
        status(error.message, true);
      } finally {
        busy = false;
        controls.forEach(control => control.disabled = false);
      }
    }

    function render(items) {
      list.replaceChildren();
      if (!items.length) list.textContent = '暂无共用模板。';
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'cloud-file';
        const thumb = document.createElement('div');
        thumb.className = 'cloud-thumb';
        const image = document.createElement('img');
        image.alt = '';
        image.loading = 'lazy';
        image.src = imageURL(item, 'preview.webp');
        image.addEventListener('error', () => { thumb.textContent = '预览暂不可用'; }, { once: true });
        thumb.append(image);
        const label = document.createElement('div');
        const heading = document.createElement('strong');
        const dimensions = document.createElement('small');
        heading.textContent = `${item.code} ${item.name}`;
        dimensions.textContent = `${item.width} × ${item.height} mm · ${item.dpi} DPI${item.enabled ? '' : ' · 已停用'}`;
        label.append(heading, dimensions);
        const use = document.createElement('button');
        use.type = 'button';
        use.className = 'btn';
        use.textContent = item.enabled ? '使用模板' : '已停用';
        use.disabled = !item.enabled;
        if (item.enabled) use.addEventListener('click', () => {
          if (!window.confirm('打开模板会替换当前排版。请先保存需要保留的排版。')) return;
          perform(async () => {
            const record = await client.request(detailPath(item));
            if (!record.enabled) throw Error('这个模板已停用，请刷新列表。');
            const background = new Image();
            background.src = imageURL(record, 'background.png');
            try { await background.decode(); }
            catch { throw Error('模板底图无法读取，请刷新列表后重试。'); }
            open(record, background);
            report(`已打开 ${record.code} ${record.name}`);
            dialog.close();
          });
        });
        row.append(thumb, label, use);
        list.append(row);
      }
    }

    async function refresh() {
      let items;
      try { items = await client.request(path); }
      catch (error) {
        if (error.status === 404) throw Error('此站点尚未启用网页与 PC 共用模板库。');
        throw error;
      }
      login.hidden = true;
      content.hidden = false;
      const used = new Set(items.map(item => item.code));
      let next = 14;
      while (used.has(`A${next}`)) next++;
      suggestedCode = `A${next}`;
      code.placeholder = `留空使用 ${suggestedCode}`;
      render(items);
    }

    function save(item) {
      const name = title.value.trim();
      const number = item?.code || (code.value.trim() || suggestedCode).toUpperCase();
      if (!name || [...name].length > 80 || !/^A\d{2,11}$/.test(number)) {
        status('请输入 80 字以内的模板名称和类似 A14 的编号。', true);
        return;
      }
      perform(async () => {
        const draft = await capture();
        const body = new FormData();
        body.set('draft', JSON.stringify({ name, code: number, version: item?.version || 0, ...draft.spec }));
        body.set('background', draft.background, 'background.png');
        body.set('preview', draft.preview, 'preview.webp');
        const saved = await client.request(item ? detailPath(item) : path, { method: item ? 'PUT' : 'POST', body });
        if (item) updated(saved);
        code.value = '';
        report(`已保存共用模板 ${saved.code} ${saved.name}`);
        try { await refresh(); status(`已保存 ${saved.code}，PC 同步后可使用。`); }
        catch { status(`已保存 ${saved.code}，可手动刷新列表。`); }
      });
    }

    entry.addEventListener('click', () => {
      const item = current();
      title.value = item?.name || '';
      code.value = '';
      find('[data-update]').hidden = !item;
      find('[data-update]').textContent = item ? `更新 ${item.code}` : '更新当前模板';
      dialog.showModal();
      perform(async () => { await refresh(); status(''); });
    });
    login.addEventListener('submit', event => {
      event.preventDefault();
      const password = login.elements.password.value;
      login.elements.password.value = '';
      perform(async () => { await client.json('/tool-session', 'POST', { password }); await refresh(); status(''); });
    });
    form.addEventListener('submit', event => { event.preventDefault(); save(null); });
    find('[data-update]').addEventListener('click', () => { const item = current(); if (item) save(item); });
    find('[data-refresh]').addEventListener('click', () => perform(async () => { await refresh(); status(''); }));
    find('[data-close]').addEventListener('click', () => { if (!busy) dialog.close(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  }

  globalThis.HeartStarSharedTemplateLibrary = { mount };
})();
