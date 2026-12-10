(function () {
  var bar = document.querySelector('[data-plan-bar]');
  if (!bar) return;

  function applyData(data) {
    bar.value = data.percent;
    bar.setAttribute('aria-valuenow', String(data.percent));
    bar.setAttribute('aria-label', 'Выполнение плана: ' + data.percent + ' процентов');
    var pctEl = document.querySelector('[data-plan-percent]');
    if (pctEl) pctEl.textContent = data.percent + '%';
    if (data.items) {
      data.items.forEach(function (item) {
        var row = document.querySelector('[data-plan-item-id="' + item.id + '"]');
        if (row) row.classList.toggle('plan-item-done', item.completed);
        var reasonsEl = document.querySelector('[data-plan-reasons="' + item.id + '"]');
        if (reasonsEl) {
          reasonsEl.textContent = item.reasons.length
            ? item.reasons.join(' · ')
            : item.completed
              ? ''
              : 'В процессе';
        }
      });
    }
  }

  setInterval(function () {
    fetch('/student/plan.json', { credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) return null;
        return r.json();
      })
      .then(function (data) {
        if (data) applyData(data);
      });
  }, 5000);
})();
