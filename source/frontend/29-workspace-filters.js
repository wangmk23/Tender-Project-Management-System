// ── 侧栏项目状态筛选
(() => {
  function compactFilters(group) {
    if (!group || group.querySelector('.extra-states')) return;
    const lessUsed = Array.from(group.querySelectorAll('button[data-filter]')).filter(button =>
      ['done', 'liubiao', 'feibiao', 'terminated'].includes(button.dataset.filter));
    if (!lessUsed.length) return;
    const extra = document.createElement('details');
    extra.className = 'extra-states';
    const label = document.createElement('summary');
    const choices = document.createElement('div');
    choices.className = 'extra-state-options';
    extra.append(label, choices);
    choices.append(...lessUsed);
    group.append(extra);
    function sync() {
      const selected = choices.querySelector('button.active');
      label.textContent = selected ? selected.textContent.trim() : '更多';
      label.setAttribute('aria-label', selected ? '更多状态，当前为' + selected.textContent.trim() : '更多项目状态');
      label.classList.toggle('chosen', Boolean(selected));
      group.querySelectorAll('button[data-filter]').forEach(button =>
        button.setAttribute('aria-pressed', String(button.classList.contains('active'))));
    }
    group.addEventListener('click', event => {
      const button = event.target.closest('button[data-filter]');
      if (!button) return;
      sync();
      if (extra.open) {
        extra.open = false;
        if (choices.contains(button)) label.focus();
      }
    });
    group.addEventListener('keydown', event => {
      if (event.key === 'Escape' && extra.open) { extra.open = false; label.focus(); }
    });
    document.addEventListener('click', event => {
      if (extra.open && !extra.contains(event.target)) extra.open = false;
    });
    sync();
  }
  compactFilters(document.querySelector("#sidebar .sidebar-filters"));
})();
