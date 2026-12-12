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

  function here() { return location.pathname + location.search; }

  // 요청마다 지금 화면을 읽어 같이 보낸다. 스냅샷이 ref를 새로 매기므로 서버가 고른 ref는 이 화면 기준이다.
  function post(body) {
    busy = true;
    body.path = here();
    body.snapshot = window.agentSnapshot(document);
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
    post({ observation: { ok: ok, detail: detail, path: here() } });
  }

  function handle(out) {
    (out.notices || []).forEach(function (n) { add('notice', n); });
    if (out.error) return add('notice', out.error);
    if (out.type === 'message') {
      add('assistant', out.text);
      if (out.proposal) renderProposal(out.proposal);
      return;
    }
    var a = out.action;
    add('action', a.note || (a.type === 'navigate' ? '이동: ' + a.path : '클릭'));
    setTimeout(function () { execute(a); }, 400); // 사용자가 무엇을 하는지 볼 수 있게 잠깐 둔다
  }

  // 페이지가 넘어가기 시작하면 관찰은 새 페이지가 열린 뒤 보낸다(agentPending).
  var leaving = false;
  window.addEventListener('beforeunload', function () { leaving = true; });

  function execute(a) {
    store('agentPending', '1');
    if (a.type === 'navigate') {
      location.href = a.path;
      return;
    }
    var el = document.querySelector('[data-agent-ref="' + a.ref + '"]');
    if (!el) {
      store('agentPending', null);
      return observe(false, '화면에서 ref ' + a.ref + ' 요소를 찾지 못했다.');
    }
    el.click();
    // 같은 페이지 안에서 바뀌는 클릭(인원·좌석·모달)은 화면이 반영될 때까지 잠깐 기다렸다가 새 화면을 보낸다.
    setTimeout(function () {
      if (leaving) return;
      store('agentPending', null);
      var err = document.getElementById('bookError');
      var msg = err && err.style.display !== 'none' ? err.textContent.trim() : '';
      observe(!msg, msg ? '화면 오류: ' + msg : '눌렀다: ' + (a.note || 'ref ' + a.ref));
    }, 300);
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
      observe(true, '페이지 도착: ' + here() + ' (' + document.title + ')');
    }
  });
})();
