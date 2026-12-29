  // Packaged inside the reader's private scope. Only document management and
  // the active canvas are used. Do not close tabs or save opened documents.
  const inventoryError = '无法取得同一工程的完整原理图页和 PCB 清单，已停止读取。';
  const focusError = '无法确认目标图纸已经打开并激活，已停止读取。';
  const restoreError = '未能确认原活动标签已恢复。请核对当前窗口。';

  function hostRead(service, method) {
    const api = eda[service];
    requireThat(typeof api?.[method] === 'function',
      '当前编辑器缺少读取接口 ' + service + '.' + method + '。', 'plugin_unsupported');
    return api[method]();
  }

  function sameDrawing(a, b) {
    return a.id === b.id && a.kind === b.kind && a.name === b.name;
  }

  async function verifyActive(expected, check) {
    check();
    const live = await current(expected.project, check, !expected.document);
    requireThat(live.tab === expected.tab && (expected.document
      ? live.document && sameDrawing(live.document, expected.document) : !live.document)
      && live.project.id === expected.project.id && live.project.name === expected.project.name, changed);
    check();
  }

  async function listDocuments(project, check) {
    check();
    const [schematics, pages, pcbs] = await Promise.all([
      hostRead('dmt_Schematic', 'getAllSchematicsInfo'),
      hostRead('dmt_Schematic', 'getAllSchematicPagesInfo'),
      hostRead('dmt_Pcb', 'getAllPcbsInfo')
    ]);
    requireThat([schematics, pages, pcbs].every(Array.isArray), inventoryError);
    const parents = new Map();
    for (const sch of schematics) {
      const id = identifier(sch?.uuid);
      requireThat(sch.parentProjectUuid === project.id && !parents.has(id), inventoryError);
      parents.set(id, sch);
    }
    const documents = [], ids = new Set();
    for (const [kind, group] of [['schematic', pages], ['pcb', pcbs]]) {
      for (const item of group) {
        const id = identifier(item?.uuid);
        const name = required(item.name);
        const parent = kind === 'schematic' ? item.parentSchematicUuid : item.parentProjectUuid;
        requireThat(!ids.has(id) && !parents.has(id)
          && (kind === 'schematic' ? parents.has(parent) : parent === project.id)
          && (!item.parentProjectUuid || item.parentProjectUuid === project.id), inventoryError);
        ids.add(id);
        documents.push({ id, name, kind });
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
    await currentProject(project);
    check();
    return documents;
  }

  async function waitForDrawing(expected, check, failure) {
    // V3 lacks a document-ready notification. The selected tab can precede
    // its canvas, so require two consistent tab and canvas observations.
    let matched = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 150));
      check();
      await currentProject(expected.project);
      check();
      const info = await hostRead('dmt_SelectControl', 'getCurrentDocumentInfo');
      requireThat(!info?.parentProjectUuid || info.parentProjectUuid === expected.project.id, changed);
      if (info?.tabId !== expected.tab || (expected.document && info.uuid !== expected.document.id)) {
        matched = false;
        continue;
      }
      if (!expected.document) return verifyActive(expected, check);
      let live;
      try {
        live = await current(expected.project, check);
      } catch (error) {
        if (error instanceof Notice && error.code !== 'plugin_read_failed') throw error;
        // The tab may be selected while the canvas is still loading.
      }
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

  async function restoreDrawing(target, last, previous, check) {
    check();
    const project = await currentProject(target.project);
    check();
    const active = await hostRead('dmt_SelectControl', 'getCurrentDocumentInfo');
    if (active?.tabId === target.tab) return verifyActive(target, check);
    // If the user has taken focus elsewhere, never override that choice.
    const owned = [last, previous].some(item => item?.document && active?.uuid === item.document.id
      && (!item.tab || active.tabId === item.tab));
    requireThat(owned
      && (!active.parentProjectUuid || active.parentProjectUuid === project.id), restoreError);
    check();
    requireThat(await eda.dmt_EditorControl.activateDocument(target.tab) !== false, restoreError);
    await waitForDrawing(target, check, restoreError);
  }

  function selectDocuments(request, documents) {
    if (request.op === 'compare') {
      const sheets = documents.filter(d => d.kind === 'schematic');
      const boards = documents.filter(d => d.kind === 'pcb'
        && (request.pcb_id === undefined || d.id === request.pcb_id));
      if (request.pcb_id !== undefined) requireThat(boards.length, invalidTarget, 'unknown_document');
      requireThat(sheets.length && boards.length === 1, invalidTarget, 'comparison_scope');
      return [...sheets, boards[0]];
    }
    if (request.scope === 'project') return documents;
    const selected = documents.find(d => d.id === request.document_id);
    requireThat(selected, invalidTarget, 'unknown_document');
    return [selected];
  }

  async function readSelection(start, selected, request, search, check, beforeSwitch) {
    const desk = eda.dmt_EditorControl;
    const pages = [];
    let bytes = 0, active = start, previous;
    try {
      for (const document of selected) {
        check();
        if (document.id !== active.document?.id) {
          requireThat(typeof desk?.openDocument === 'function' && typeof desk.activateDocument === 'function',
            unsupported, 'plugin_unsupported');
          await beforeSwitch();
          await verifyActive(active, check);
          previous = active;
          active = { project: start.project, document };
          active.tab = await desk.openDocument(document.id);
          requireThat(typeof active.tab === 'string' && active.tab.trim(), focusError);
          check();
          await currentProject(start.project);
          check();
          const info = await hostRead('dmt_SelectControl', 'getCurrentDocumentInfo');
          requireThat(!info?.parentProjectUuid || info.parentProjectUuid === start.project.id, changed, 'project_changed');
          if (info?.tabId !== active.tab) {
            requireThat(!info || info.tabId === previous.tab, changed);
            check();
            requireThat(await desk.activateDocument(active.tab) !== false, focusError);
          }
          await waitForDrawing(active, check, focusError);
          previous = undefined;
        }
        const page = await readPage(active, request, search, check);
        await verifyActive(active, check);
        bytes += new Blob([JSON.stringify(page)]).size;
        requireThat(bytes <= maxReplyBytes, tooLarge);
        pages.push(page);
      }
    } finally {
      if (active !== start) await restoreDrawing(start, active, previous, check);
    }
    return pages;
  }

  // Only these operations and scopes may cause calls into the editor. All
  // document IDs passed to openDocument come from the bound project's tree.
  async function query(bound, request, check, beforeSwitch) {
    const op = request?.op;
    requireThat(['project','documents','overview','search','assess','bom','nets','compare'].includes(op),
      unsupported, 'plugin_unsupported');
    const project = await currentProject(bound);
    check();
    if (op === 'project') return { project };
    if (op === 'documents') {
      const documents = await listDocuments(project, check);
      const info = await available(() => eda.dmt_SelectControl.getCurrentDocumentInfo());
      await currentProject(bound);
      requireThat(!info?.parentProjectUuid || info.parentProjectUuid === project.id, changed, 'project_changed');
      const active = documents.find(doc => doc.id === info?.uuid);
      return { project, documents, active_document_id: active?.id ?? null };
    }

    const scope = request.scope;
    requireThat(['active', 'document', 'project'].includes(scope)
      && (op !== 'compare' || scope === 'project')
      && (op === 'compare' || request.pcb_id === undefined)
      && (scope === 'document' ? typeof request.document_id === 'string' && request.document_id.length
        : request.document_id === undefined), unsupported, 'plugin_unsupported');
    const search = op === 'search' ? searchFilter(request) : undefined;
    const start = await current(project, check, scope !== 'active');
    let selected = [start.document];
    if (scope === 'project' || (scope === 'document' && request.document_id !== start.document?.id)) {
      const documents = await listDocuments(project, check);
      requireThat(!start.document || documents.some(d => sameDrawing(d, start.document)), inventoryError);
      selected = selectDocuments(request, documents);
      // Start on the active page only if it belongs to this selection.
      const index = selected.findIndex(d => d.id === start.document?.id);
      if (index > 0) selected.unshift(...selected.splice(index, 1));
    }
    const pages = await readSelection(start, selected, request, search, check, beforeSwitch);
    return { project, pages };
  }
