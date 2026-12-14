const HistoryManager = (() => {
    let past = [];
    let future = [];
    const MAX_STEPS = 50;
    let getStateFn = null;
    let setStateFn = null;

    function clone(data) {
        return JSON.parse(JSON.stringify(data));
    }

    function init({ getState, setState }) {
        getStateFn = getState;
        setStateFn = setState;

        const undoBtn = document.getElementById('undoBtn');
        const redoBtn = document.getElementById('redoBtn');
        if (undoBtn) undoBtn.addEventListener('click', undo);
        if (redoBtn) redoBtn.addEventListener('click', redo);

        window.addEventListener('keydown', (e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                e.shiftKey ? redo() : undo();
            } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
            }
        });

        updateButtons();
    }

    function save() {
        if (!getStateFn) return;
        past.push(clone(getStateFn()));
        if (past.length > MAX_STEPS) past.shift();
        future = []; // Clear redo stack whenever a new action occurs
        updateButtons();
    }

    function discardLast() {
        if (past.length > 0) {
            past.pop();
            updateButtons();
        }
    }

    function undo() {
        if (!past.length || !getStateFn || !setStateFn) return;
        future.push(clone(getStateFn()));
        const prev = past.pop();
        setStateFn(prev);
        updateButtons();
    }

    function redo() {
        if (!future.length || !getStateFn || !setStateFn) return;
        past.push(clone(getStateFn()));
        const next = future.pop();
        setStateFn(next);
        updateButtons();
    }

    function updateButtons() {
        const undoBtn = document.getElementById('undoBtn');
        const redoBtn = document.getElementById('redoBtn');
        if (undoBtn) undoBtn.disabled = past.length === 0;
        if (redoBtn) redoBtn.disabled = future.length === 0;
    }

    return { init, save, discardLast, undo, redo };
})();