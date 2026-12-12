import request from 'supertest';
import { JSDOM } from 'jsdom';
import { BrowserAction, normSnapshot, Observation, Snapshot } from '../src/agent/types';
const agentSnapshot = require('../src/public/agent-snapshot.js');
// jsdom은 페이지 이동을 구현하지 않는다. location.href 대입이 지나가는 내부 메서드를 바꿔 이동할 주소만 받는다.
const { implForWrapper } = require('jsdom/lib/jsdom/living/generated/utils');

const ORIGIN = 'http://fly.test';
export type Http = ReturnType<typeof request.agent>;

// 앱이 내려준 실제 HTML을 jsdom에 올리고 인라인 스크립트(인원 버튼·좌석·모달·goToCheckout)를 그대로 돌린다.
// 외부 리소스(/agent.js·CSS·이미지)는 불러오지 않는다. 패널 대신 평가 실행기가 runStep을 직접 부른다.
export class PageDriver {
  dom: JSDOM | null = null;
  path = '';
  status = 0;
  private target: string | null = null;

  constructor(private http: Http) {}

  async load(path: string) {
    const res = await this.http.get(path).redirects(5);
    const final = res.redirects.length ? new URL(res.redirects[res.redirects.length - 1]) : null;
    this.path = final ? final.pathname + final.search : path;
    this.status = res.status;
    this.dom?.window.close();
    const html = /html/.test(res.type) ? res.text : '<!DOCTYPE html><html><head><title></title></head><body><pre></pre></body></html>';
    const dom = new JSDOM(html, { url: ORIGIN + this.path, runScripts: 'dangerously' });
    const doc = dom.window.document;
    if (!/html/.test(res.type)) doc.querySelector('pre')!.textContent = res.text; // 결제 페이지 검증 오류는 text/plain이다
    // 링크 클릭: 페이지 스크립트가 막지 않은(preventDefault 안 한) 경우만 이동으로 본다.
    dom.window.addEventListener('click', (e) => {
      const a = (e.target as Element).closest?.('a[href]');
      if (!a || e.defaultPrevented) return;
      this.target = a.getAttribute('href');
      e.preventDefault();
    });
    // 스크립트 이동: 회차 버튼(proceedToShowtime)·결제 확인(goToCheckout)의 location.href 대입.
    implForWrapper(dom.window.location)._locationObjectNavigate = (url: { path: string[]; query: string | null }) => {
      this.target = '/' + url.path.join('/') + (url.query === null ? '' : `?${url.query}`);
    };
    this.dom = dom;
  }

  // 패널과 같은 코드로 화면을 읽고, 라우트처럼 JSON을 거쳐 normSnapshot으로 정리한다.
  snapshot(): Snapshot | null {
    return normSnapshot(JSON.parse(JSON.stringify(agentSnapshot(this.dom!.window.document))));
  }

  private arrived(): Observation {
    return { ok: true, detail: `페이지 도착: ${this.path} (${this.dom!.window.document.title})`, path: this.path };
  }

  // src/public/agent.js의 execute와 같은 관찰을 돌려준다.
  async exec(a: BrowserAction): Promise<Observation> {
    if (a.type === 'navigate') {
      await this.load(a.path);
      return this.arrived();
    }
    const doc = this.dom!.window.document;
    const el = doc.querySelector(`[data-agent-ref="${a.ref}"]`) as HTMLElement | null;
    if (!el) return { ok: false, detail: `화면에서 ref ${a.ref} 요소를 찾지 못했다.`, path: this.path };
    this.target = null;
    el.click();
    if (this.target) {
      await this.load(this.target);
      return this.arrived();
    }
    const err = doc.getElementById('bookError');
    const msg = err && err.style.display !== 'none' ? (err.textContent ?? '').trim() : '';
    return { ok: !msg, detail: msg ? `화면 오류: ${msg}` : `눌렀다: ${a.note || `ref ${a.ref}`}`, path: this.path };
  }
}
