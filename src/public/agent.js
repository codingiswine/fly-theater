(function () {
  var panel = document.getElementById('agentPanel');
  if (!panel) return;
  var log = document.getElementById('agentLog');
  var input = document.getElementById('agentInput');
  var busy = false;

  function store(key, val) {
    try { if (val === undefined) return sessionStorage.getItem(key); if (val === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, val); } catch (e) { return null; }
  }
  function setOpen(open) {
    panel.hidden = !open;
    document.body.classList.toggle('agent-open', open);
    store('agentOpen', open ? '1' : null);
  }
  function add(kind, text) {
    var div = document.createElement('div');
    div.className = 'agent-msg agent-' + kind;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  // 좌석 라벨 → (행, 열). seatLabels()와 같은 규칙: 행 문자 + 1부터 시작하는 열 번호.
  function renderProposal(p) {
    var card = document.createElement('div');
    card.className = 'agent-card';
    var counts = Object.keys(p.counts).filter(function (k) { return p.counts[k] > 0; })
      .map(function (k) { return ({ ADULT: '성인', TEEN: '청소년', SENIOR: '경로', DISABLED: '우대' })[k] + ' ' + p.counts[k]; }).join(', ');
    var title = document.createElement('div');
    title.textContent = p.movie + ' · ' + p.theater + ' · ' + p.start;
    var detail = document.createElement('div');
    detail.textContent = counts + ' · 좌석 ' + p.seats.join(', ') + ' · ' + p.totalPrice.toLocaleString() + '원';
    var map = document.createElement('div');
    map.className = 'agent-mini-map';
    map.style.gridTemplateColumns = 'repeat(' + p.cols + ', 1fr)';
    for (var i = 0; i < p.totalSeats; i++) {
      var label = String.fromCharCode(65 + Math.floor(i / p.cols)) + ((i % p.cols) + 1);
      var cell = document.createElement('span');
      if (p.seats.indexOf(label) !== -1) cell.className = 'pick';
      else if (p.booked.indexOf(label) !== -1) cell.className = 'booked';
      cell.title = label;
      map.appendChild(cell);
    }
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '이 자리로 예매';
    btn.addEventListener('click', function () { send('응'); });
    card.appendChild(title); card.appendChild(map); card.appendChild(detail); card.appendChild(btn);
    log.appendChild(card);
    log.scrollTop = log.scrollHeight;
  }

  function describe(a) {
    if (a.type === 'navigate') return '이동: ' + a.path;
    if (a.type === 'set_counts') return '인원 입력';
    if (a.type === 'click_seats') return '좌석 선택: ' + a.seats.join(', ');
    return '결제 페이지로 이동';
  }

  function post(body) {
    busy = true;
    body.path = location.pathname;
    return fetch('/api/agent/step', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); })
      .then(handle)
      .catch(function () { add('notice', '연결에 실패했습니다.'); })
      .finally(function () { busy = false; });
  }
  function send(text) {
    if (busy || !text) return;
    add('user', text);
    post({ message: text });
  }
  function observe(ok, detail) {
    post({ observation: { ok: ok, detail: detail, path: location.pathname } });
  }

  function handle(out) {
    (out.notices || []).forEach(function (n) { add('notice', n); });
    if (out.error) return add('notice', out.error);
    if (out.type === 'message') {
      add('assistant', out.text);
      if (out.proposal) renderProposal(out.proposal);
      return;
    }
    add('action', describe(out.action));
    setTimeout(function () { execute(out.action); }, 400); // 사용자가 무엇을 하는지 볼 수 있게 잠깐 둔다
  }

  function onSeatPage() { return typeof window.goToCheckout === 'function' && document.getElementById('resetBtn'); }

  function execute(a) {
    if (a.type === 'navigate') {
      store('agentPending', '1');
      location.href = a.path;
      return;
    }
    if (!onSeatPage()) return observe(false, '좌석 페이지가 아니다: ' + location.pathname);

    if (a.type === 'set_counts') {
      document.getElementById('resetBtn').click();
      ['ADULT', 'TEEN', 'SENIOR', 'DISABLED'].forEach(function (cat) {
        for (var i = 0; i < (a.counts[cat] || 0); i++) {
          document.querySelector('.counter-btn[data-category="' + cat + '"][data-delta="1"]').click();
          var confirm = document.querySelector('.modal-confirm[data-confirm="' + cat + '"]');
          if (confirm && confirm.closest('.modal-overlay').style.display === 'flex') confirm.click();
        }
      });
      var got = ['ADULT', 'TEEN', 'SENIOR', 'DISABLED'].map(function (c) { return c + '=' + document.getElementById('count-' + c).textContent; }).join(', ');
      return observe(true, '인원 입력 완료: ' + got);
    }

    if (a.type === 'click_seats') {
      window.selectedSeats.slice().forEach(function (l) { document.querySelector('.seat[data-label="' + l + '"]').click(); });
      var missing = a.seats.filter(function (l) { return !document.querySelector('.seat[data-label="' + l + '"]'); });
      if (missing.length) return observe(false, '선택할 수 없는 좌석(이미 예매됨): ' + missing.join(','));
      // 좌석 클릭마다 페이지가 오류를 지우므로(clearError) 오류는 한 번 누를 때마다 확인한다.
      var err = document.getElementById('bookError');
      for (var i = 0; i < a.seats.length; i++) {
        document.querySelector('.seat[data-label="' + a.seats[i] + '"]').click();
        if (err.style.display !== 'none') return observe(false, a.seats[i] + ': ' + err.textContent);
      }
      return observe(true, '좌석 선택 완료: ' + window.selectedSeats.join(','));
    }

    if (a.type === 'go_to_checkout') {
      store('agentPending', '1');
      window.goToCheckout();
    }
  }

  var toggle = document.getElementById('agentToggle');
  if (toggle) toggle.addEventListener('click', function () { setOpen(panel.hidden); });
  document.getElementById('agentClose').addEventListener('click', function () { setOpen(false); });
  document.getElementById('agentReset').addEventListener('click', function () {
    fetch('/api/agent/reset', { method: 'POST' }).then(function () { log.textContent = ''; });
  });
  document.getElementById('agentForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = input.value.trim();
    input.value = '';
    send(text);
  });

  // 페이지가 바뀌어도 대화는 서버 세션에 있으므로 다시 그린다.
  fetch('/api/agent/state').then(function (r) { return r.json(); }).then(function (s) {
    (s.history || []).forEach(function (m) { add(m.role, m.text); });
    if (s.proposal) renderProposal(s.proposal);
    if (store('agentOpen') === '1') setOpen(true);
    if (store('agentPending') === '1') {
      store('agentPending', null);
      setOpen(true);
      observe(true, '페이지 도착: ' + location.pathname + ' (' + document.title + ')');
    }
  });
})();
