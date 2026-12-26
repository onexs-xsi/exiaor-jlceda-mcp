return readPcb(async () => {
    let check;
    try {
        check = q.mode === "run" ? await eda.pcb_Drc.checkDetailed() : await eda.pcb_Drc.getDrcResult();
    } catch (error) {
        if (error?.code === "INCOMPLETE_RESULT") return {issue:"incomplete_drc"};
        throw error;
    }
    if (!Array.isArray(check?.violations) || !Number.isSafeInteger(check.totalCount) ||
        check.totalCount < 0 || !Number.isSafeInteger(check.failedItems) || check.failedItems < 0)
        return {issue:"invalid_data"};
    return {mode:q.mode, state:check.state, failed_rules:check.failedItems,
        reported_violations:check.totalCount, checked_at:check.checkedAt ?? null,
        ...page(check.violations)};
});
