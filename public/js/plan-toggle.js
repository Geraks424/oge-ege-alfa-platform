(function () {
  var meta = document.querySelector('meta[name="csrf-token"]');
  var csrf = meta ? meta.getAttribute('content') : '';
  if (!csrf) return;

  document.querySelectorAll('.plan-toggle-passed').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var itemId = btn.getAttribute('data-item-id');
      var studentId = btn.getAttribute('data-student-id');
      btn.disabled = true;
      fetch('/teacher/students/' + studentId + '/plan/items/' + itemId + '/toggle-passed', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'x-csrf-token': csrf,
        },
        body: '_csrf=' + encodeURIComponent(csrf),
      })
        .then(function (r) {
          return r.json();
        })
        .then(function (data) {
          if (!data.ok) return;
          var bar = document.querySelector('[data-plan-bar]');
          var pctEl = document.querySelector('[data-plan-percent]');
          if (bar) {
            bar.value = data.percent;
            bar.setAttribute('aria-valuenow', String(data.percent));
            bar.setAttribute('aria-label', 'Выполнение плана: ' + data.percent + ' процентов');
          }
          if (pctEl) pctEl.textContent = data.percent + '%';
          var row = document.querySelector('[data-plan-item-id="' + data.itemId + '"]');
          if (row) {
            row.classList.toggle('plan-item-done', data.completed);
          }
          var reasonsEl = document.querySelector('[data-plan-reasons="' + data.itemId + '"]');
          if (reasonsEl) {
            reasonsEl.textContent = data.reasons.length
              ? data.reasons.join(' · ')
              : data.completed
                ? ''
                : 'В процессе';
          }
          btn.setAttribute('aria-pressed', data.teacherPassed ? 'true' : 'false');
          btn.textContent = data.teacherPassed ? 'Снять «пройдено»' : 'Отметить пройденным';
          btn.classList.toggle('btn-primary', !data.teacherPassed);
          btn.classList.toggle('btn-secondary', data.teacherPassed);
        })
        .finally(function () {
          btn.disabled = false;
        });
    });
  });
})();
