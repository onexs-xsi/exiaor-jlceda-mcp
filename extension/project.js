  // Packaged inside the reader's private scope. Only document management and
  // the active canvas are used. Do not close tabs or save opened documents.
  const inventoryError = '无法取得同一工程的完整原理图页和 PCB 清单，已停止读取。';
  const focusError = '无法确认目标图纸已经打开并激活，已停止读取。';
  const restoreError = '未能确认原活动标签已恢复。请核对当前窗口。';

  function hostRead(service, method) {
    const api = eda[service];
    requireThat(typeof api?.[method] === 'function',
      '当前编辑器缺少读取接口 ' + service + '.' + method + '。');
    return api[method]();
  }

  function sameDrawing(a, b) {
    return a.id === b.id && a.kind === b.kind && a.name === b.name;
  }

  async function verifyActive(expected, check) {
    check();
    const live = await current();
    requireThat(live.tab === expected.tab && sameDrawing(live.document, expected.document)
      && live.project.id === expected.project.id && live.project.name === expected.project.name, changed);
    check();
  }

  async function planProject(target, check) {
    await verifyActive(target, check);
    const [schematics, pages, pcbs] = await Promise.all([
      hostRead('dmt_Schematic', 'getAllSchematicsInfo'),
      hostRead('dmt_Schematic', 'getAllSchematicPagesInfo'),
      hostRead('dmt_Pcb', 'getAllPcbsInfo')
    ]);
    requireThat([schematics, pages, pcbs].every(Array.isArray), inventoryError);
    const project = target.project.id;
    const parents = new Map();
    for (const sch of schematics) {
      const id = identifier(sch?.uuid);
      requireThat(sch.parentProjectUuid === project && !parents.has(id), inventoryError);
      parents.set(id, sch);
    }
    const documents = [], ids = new Set(), keys = [];
    for (const [kind, group] of [['schematic', pages], ['pcb', pcbs]]) {
      for (const item of group) {
        const id = identifier(item?.uuid);
        const name = required(item.name);
        const parent = kind === 'schematic' ? item.parentSchematicUuid : item.parentProjectUuid;
        requireThat(!ids.has(id) && !parents.has(id)
          && (kind === 'schematic' ? parents.has(parent) : parent === project)
          && (!item.parentProjectUuid || item.parentProjectUuid === project), inventoryError);
        ids.add(id);
        documents.push({ id, name, kind });
        keys.push(JSON.stringify([id, name, kind, parent]));
      }
    }
    // Some hosts also include the page list on each schematic. If supplied,
    // fail closed on an inconsistent tree instead of sending a partial project.
    const byPage = new Map(pages.map(page => [page.uuid, page.parentSchematicUuid]));
    for (const sch of schematics) {
      if (!Array.isArray(sch.page)) continue;
      for (const page of sch.page) {
        requireThat(byPage.get(page?.uuid) === sch.uuid, inventoryError);
        byPage.delete(page.uuid);
      }
    }
    for (const parent of byPage.values()) {
      requireThat(!Array.isArray(parents.get(parent).page), inventoryError);
    }
    requireThat(documents.some(doc => sameDrawing(doc, target.document)), inventoryError);
    await verifyActive(target, check);
    return { documents, fingerprint: JSON.stringify([project, target.project.name, keys.sort()]) };
  }

  async function waitForDrawing(expected, check, failure) {
    // V3 lacks a document-ready notification. The selected tab can precede
    // its canvas, so require two consistent tab and canvas observations.
    let matched = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
      check();
      const info = await eda.dmt_SelectControl.getCurrentDocumentInfo();
      requireThat(!info?.parentProjectUuid || info.parentProjectUuid === expected.project.id, changed);
      if (info?.uuid !== expected.document.id || info?.tabId !== expected.tab) {
        matched = false;
        continue;
      }
      let live;
      try { live = await current(); } catch { /* Canvas may still be loading. */ }
      if (!live) {
        matched = false;
        continue;
      }
      requireThat(live.project.id === expected.project.id && live.project.name === expected.project.name
        && live.tab === expected.tab && sameDrawing(live.document, expected.document), changed);
      if (matched) return;
      matched = true;
    }
    throw new Notice(failure);
  }

  async function restoreDrawing(target, last, previous) {
    const active = await eda.dmt_SelectControl.getCurrentDocumentInfo();
    if (active?.tabId === target.tab) return verifyActive(target, () => {});
    // If the user has taken focus elsewhere, never override that choice.
    const project = await eda.dmt_Project.getCurrentProjectInfo();
    const owned = [last, previous].some(item => item && active?.uuid === item.document.id
      && (!item.tab || active.tabId === item.tab));
    requireThat(project?.uuid === target.project.id && owned
      && (!active.parentProjectUuid || active.parentProjectUuid === project.uuid), restoreError);
    requireThat(await eda.dmt_EditorControl.activateDocument(target.tab) !== false, restoreError);
    await waitForDrawing(target, () => {}, restoreError);
  }

  async function captureProject(target, plan, check) {
    const start = await planProject(target, check);
    requireThat(start.fingerprint === plan.fingerprint, changed);
    const desk = eda.dmt_EditorControl;
    const others = start.documents.filter(doc => doc.id !== target.document.id);
    requireThat(!others.length || (typeof desk?.openDocument === 'function'
      && typeof desk.activateDocument === 'function'), '读取多张图纸需要编辑器提供打开和激活文档的接口。');
    const snapshots = [];
    let bytes = 0, active = target, previous;
    try {
      for (const document of [target.document, ...others]) {
        if (document.id !== target.document.id) {
          previous = active;
          active = { project: target.project, document };
          active.tab = await desk.openDocument(document.id);
          requireThat(typeof active.tab === 'string' && active.tab.trim(), focusError);
          const selected = await eda.dmt_SelectControl.getCurrentDocumentInfo();
          requireThat(!selected?.parentProjectUuid || selected.parentProjectUuid === target.project.id, changed);
          if (selected?.tabId !== active.tab) {
            requireThat(!selected || selected.tabId === previous.tab, changed);
            check();
            requireThat(await desk.activateDocument(active.tab) !== false, focusError);
          }
          await waitForDrawing(active, check, focusError);
          previous = undefined;
        }
        check();
        const snapshot = await capture(active, check);
        await verifyActive(active, check);
        bytes += new Blob([JSON.stringify(snapshot)]).size;
        requireThat(bytes <= 64 * 1024 * 1024, '读取结果超过 64 MiB，已停止本次操作。');
        snapshots.push(snapshot);
      }
    } finally {
      // Restoration is independent of the pairing deadline.
      if (active !== target) await restoreDrawing(target, active, previous);
    }
    requireThat((await planProject(target, check)).fingerprint === plan.fingerprint, changed);
    return snapshots;
  }
