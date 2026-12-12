// 현재 페이지를 에이전트가 읽을 수 있는 작은 JSON으로 요약한다.
// 누를 수 있는 요소마다 data-agent-ref 번호를 붙이고, 서버는 그 번호로 요소를 찾아 게이트 판정을 한다.
// 브라우저(window.agentSnapshot)와 평가용 jsdom(require) 양쪽에서 같은 코드를 쓴다.
(function () {
  var seq = 0;
  var CATS = ['ADULT', 'TEEN', 'SENIOR', 'DISABLED'];
  // 내비게이션·푸터·에이전트 패널·스크립트는 읽지 않는다.
  var SKIP = 'nav, header.brand, footer, #agentPanel, script, style, noscript, template';
  var PAYMENT = /^\/showtimes\/\d+\/(checkout|pay)/;

  function ymd(d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function squash(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
  function skipped(el) { return !!el.closest(SKIP); }
  // 숨긴 모달 등은 인라인 display:none이나 hidden 속성으로 가려진다(이 사이트의 방식).
  function hidden(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement) {
      if (n.hidden || (n.style && n.style.display === 'none')) return true;
    }
    return false;
  }
  function samePath(a) {
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) !== '/' || href.charAt(1) === '/') return null;
    return href;
  }

  function agentSnapshot(doc) {
    var loc = doc.location || {};
    var path = (loc.pathname || '/') + (loc.search || '');
    var onPayment = PAYMENT.test(loc.pathname || '');
    var elements = [];

    doc.querySelectorAll('[data-agent-ref]').forEach(function (el) { el.removeAttribute('data-agent-ref'); });
    function add(el, item) {
      var out = { ref: elements.length + 1 };
      for (var k in item) out[k] = item[k];
      el.setAttribute('data-agent-ref', String(out.ref));
      elements.push(out);
    }

    // 결제 페이지에서는 아무 요소도 내보내지 않는다(결제 버튼이 스냅샷에 나타나면 안 된다).
    if (!onPayment) {
      var checkoutModal = doc.getElementById('checkoutModal');
      var checkoutOpen = checkoutModal && checkoutModal.style.display === 'flex';
      var nodes = doc.querySelectorAll('a[href], .seat[data-label], .counter-btn, .modal-confirm[data-confirm], #resetBtn, #confirmBookBtn, #checkoutConfirmBtn');
      nodes.forEach(function (el) {
        if (skipped(el)) return;
        if (el.id === 'payBtn') return;
        if (el.id === 'checkoutConfirmBtn') { if (checkoutOpen) add(el, { kind: 'checkout', text: squash(el.textContent) }); return; }
        if (el.id === 'confirmBookBtn') { if (!checkoutOpen) add(el, { kind: 'checkout', text: squash(el.textContent) }); return; }
        if (el.matches('.modal-confirm')) {
          var cat = el.getAttribute('data-confirm');
          if (CATS.indexOf(cat) !== -1 && !hidden(el)) add(el, { kind: 'modal_confirm', text: squash(el.textContent), category: cat });
          return;
        }
        if (hidden(el)) return;
        if (el.id === 'resetBtn') return add(el, { kind: 'reset', text: squash(el.textContent) });
        if (el.matches('.counter-btn')) {
          var c = el.getAttribute('data-category');
          var d = Number(el.getAttribute('data-delta'));
          var lab = el.closest('.ticket-type') && el.closest('.ticket-type').querySelector('.ticket-type-label');
          var name = lab && lab.firstChild ? squash(lab.firstChild.textContent) : c; // "성인<br><small>가격</small>"의 첫 글
          return add(el, { kind: 'counter', text: name + ' ' + (d > 0 ? '+' : '-'), category: c, delta: d > 0 ? 1 : -1 });
        }
        if (el.matches('.seat[data-label]')) {
          var label = el.getAttribute('data-label');
          var seat = { kind: 'seat', text: label, label: label };
          if (el.classList.contains('selected')) seat.selected = true;
          return add(el, seat);
        }
        var href = samePath(el);
        if (!href) return;
        var kind = el.classList.contains('showtime-btn') ? 'showtime' : el.classList.contains('date-item') ? 'date_tab' : 'link';
        var text = squash(el.textContent) || squash(el.getAttribute('aria-label'));
        // 영화 목록의 "예매하기"·포스터 링크는 글만으로 어느 영화인지 모른다. 카드의 포스터 alt로 제목을 붙인다.
        var card = el.closest('.movie-card');
        var img = card && card.querySelector('img[alt]');
        if (img) text = squash(img.getAttribute('alt').replace(/ 포스터$/, '')) + ' · ' + text;
        // 날짜 탭은 "13 일"처럼 일(日)만 보인다. 오늘/내일을 헷갈리지 않게 전체 날짜를 붙인다.
        var dm = kind === 'date_tab' && /[?&]date=(\d{4}-\d{2}-\d{2})/.exec(href);
        if (dm) text = dm[1] + ' (' + text + ')';
        var start = kind === 'showtime' && el.getAttribute('data-start');
        if (start && !isNaN(Date.parse(start))) text = ymd(new Date(start)) + ' ' + text;
        var item = { kind: kind, text: text.slice(0, 100), href: href };
        if (el.classList.contains('selected') || el.classList.contains('active')) item.selected = true;
        add(el, item);
      });
    }

    var snap = { snapshotId: Date.now().toString(36) + '-' + (++seq), path: path, title: squash(doc.title), elements: elements };
    var seatPage = readSeatPage(doc, loc.pathname || '');
    if (seatPage) snap.seatPage = seatPage;
    snap.text = mainText(doc).slice(0, 1500);
    return snap;
  }

  // 좌석 페이지 상태. 예매된 좌석 div에는 data-label이 없어 격자 위치로 라벨을 만든다(seatLabels와 같은 규칙).
  function readSeatPage(doc, pathname) {
    var m = /^\/showtimes\/(\d+)$/.exec(pathname);
    var rows = doc.querySelectorAll('.seat-grid .seat-row');
    if (!m || !rows.length) return null;
    var cols = 0, total = 0, booked = [], domSelected = [];
    rows.forEach(function (row, r) {
      var seats = row.querySelectorAll('.seat');
      cols = Math.max(cols, seats.length);
      total += seats.length;
      seats.forEach(function (el, c) {
        var label = String.fromCharCode(65 + r) + (c + 1);
        if (el.classList.contains('booked')) booked.push(label);
        else if (el.classList.contains('selected')) domSelected.push(label);
      });
    });
    var win = doc.defaultView;
    var selected = win && Array.isArray(win.selectedSeats) ? win.selectedSeats.slice() : domSelected;
    var counts = {};
    CATS.forEach(function (cat) {
      var el = doc.getElementById('count-' + cat);
      counts[cat] = el ? Number(el.textContent) || 0 : 0;
    });
    var err = doc.getElementById('bookError');
    return {
      showtimeId: Number(m[1]),
      totalSeats: total,
      cols: cols,
      booked: booked,
      selected: selected,
      counts: counts,
      error: err && !hidden(err) ? squash(err.textContent) : '',
    };
  }

  // 화면에 보이는 본문 글. 좌석 격자는 seatPage에 이미 있으니 뺀다.
  function mainText(doc) {
    var out = [];
    var walker = doc.createTreeWalker(doc.body, 4 /* NodeFilter.SHOW_TEXT */);
    for (var n = walker.nextNode(); n; n = walker.nextNode()) {
      var p = n.parentElement;
      if (!p || skipped(p) || p.closest('.seat-grid') || hidden(p)) continue;
      var t = squash(n.nodeValue);
      if (t) out.push(t);
    }
    return out.join(' ');
  }

  if (typeof window !== 'undefined') window.agentSnapshot = agentSnapshot;
  if (typeof module !== 'undefined' && module.exports) module.exports = agentSnapshot;
})();
