// 내 정보 → 홍보 프로필 탭 (인스타용 문구 · 블로그용 글 · 인스타 포스터)
// - 문구는 profile/main 문서의 promoInsta / promoBlog에 저장 (저장은 profile.js의 saveProfilePatch로)
//   · 값이 아예 없으면(처음) 아래 기본 문구를 보여줌
//   · 사용자가 비워서 저장하면('') 빈 상태 안내를 보여줌
// - 포스터는 캔버스로 1080×1350(인스타 4:5) PNG를 그림. 포스터용 사진은 작게 줄인 JPEG로 profile/main.posterPhoto에 저장
//   (Firebase Storage는 쓰지 않음 — 프로필 사진과 같은 방식). 포스터 사진이 없으면 프로필 사진 사용
// - 포스터의 학력·자격증 / 경력 / 수상 내역은 profile/main.posterCredentials에 저장하고 "내역 편집"으로 고침
//   · 처음 한 번은 아래 원문 내역을 초기 데이터로 옮김(profile.js의 migratePosterCredentials) → 화면은 그대로
//   · 인스타·블로그 "기본 문구"는 아래 원문 내역으로 만든 것 그대로 (요청 범위가 포스터라서)
// - 경력·수상 내역은 사용자가 준 원문 그대로 사용. 없는 내용(가격·후기·연락처 등)은 넣지 않는다.

import { escapeHtml, copyToClipboard, showToast, openFormModal, closeFormModal, openConfirmModal } from './ui.js';

// ---------- 원문 경력·수상 내역 ----------
const EDUCATION = [
  '인천대학교 운동건강학부 PT 전공',
  '생활 체육 지도자 2급 보디빌딩'
];
const CAREERS = [
  '현) 2024. 05 ~ 팀크루즈 주안 역도 코치',
  '현) 2025. 12 ~ 에이드 송도 코치'
];
// 원문 순서(오래된 것부터). event + result = 원문 한 줄
const AWARDS = [
  { medal: 'bronze', event: '2024 고성 전국 생활 체육 역도 대회', result: '-89 종합 동메달' },
  { medal: 'bronze', event: '2025 고성 전국 생활 체육 역도 대회', result: '-89 종합 동메달' },
  { medal: 'gold', event: '2026 경기도의장배 역도 대회', result: '-110 인상 금/용상 은/종합 금메달' },
  { medal: 'silver', event: '2026 고성 전국 생활 체육 역도 대회', result: '-95 인상/용상/종합 은메달' }
];
const MEDAL_EMOJI = { gold: '🥇', silver: '🥈', bronze: '🥉' };
const MEDAL_COLOR = { gold: '#F5C443', silver: '#E3E3E3', bronze: '#C07A45' };
const awardLine = (a) => `${a.event} ${a.result}`;
// 인스타·포스터는 대표 수상(금메달 → 은메달 → 동메달)이 먼저 보이도록
const AWARDS_RECENT_FIRST = [AWARDS[2], AWARDS[3], AWARDS[1], AWARDS[0]];

// ---------- 포스터 내역 (편집 가능) ----------
// 저장 형태: { certs: [문장], careers: [문장], awards: [{ medal: gold|silver|bronze, event, result }] }
// 수상은 포스터에 위에서부터 이 순서로 그림 (처음 값 = 금 → 은 → 동 순서의 원문)
const CRED_LIMITS = { certs: 3, careers: 6, awards: 6 };
const CRED_LABELS = { certs: '학력·자격증', careers: '경력', awards: '수상' };
const MEDALS = ['gold', 'silver', 'bronze'];
const MEDAL_LABEL = { gold: '금메달', silver: '은메달', bronze: '동메달' };
const DEFAULT_CREDENTIALS = {
  certs: [...EDUCATION],
  careers: [...CAREERS],
  awards: AWARDS_RECENT_FIRST.map(a => ({ ...a }))
};
let promoLoadError = '';

function credentialsOf(p) {
  const c = p && p.posterCredentials;
  if (!c || typeof c !== 'object') return DEFAULT_CREDENTIALS;   // 아직 옮기기 전이면 원문 그대로
  const strs = (arr) => (Array.isArray(arr) ? arr : []).map(x => String(x || '').trim()).filter(Boolean);
  return {
    certs: strs(c.certs),
    careers: strs(c.careers),
    awards: (Array.isArray(c.awards) ? c.awards : [])
      .filter(a => a && (String(a.event || '').trim() || String(a.result || '').trim()))
      .map(a => ({ medal: MEDALS.includes(a.medal) ? a.medal : 'gold', event: String(a.event || '').trim(), result: String(a.result || '').trim() }))
  };
}

function setPromoLoadError(msg) { promoLoadError = msg || ''; }

const DEFAULT_INSTA = [
  '조현준 | 역도 코치 · PT',
  '',
  `🎓 ${EDUCATION[0]}`,
  `📜 ${EDUCATION[1]}`,
  '',
  ...CAREERS.map(c => `💼 ${c}`),
  '',
  '🏆 수상',
  ...AWARDS_RECENT_FIRST.map(a => `${MEDAL_EMOJI[a.medal]} ${awardLine(a)}`),
  '',
  '#역도 #역도코치 #PT #주안 #송도'
].join('\n');

const DEFAULT_BLOG = [
  '조현준 트레이너 프로필',
  '',
  '안녕하세요, 역도 코치이자 트레이너 조현준입니다.',
  '인천대학교 운동건강학부에서 PT를 전공했고, 지금은 팀크루즈 주안에서 역도 코치로, 에이드 송도에서 코치로 일하고 있습니다.',
  '회원분들을 지도하면서 직접 생활 체육 역도 대회에도 출전하며 기록을 쌓아 왔습니다.',
  '',
  '■ 학력 · 자격',
  ...EDUCATION.map(e => `- ${e}`),
  '',
  '■ 현재 경력',
  ...CAREERS.map(c => `- ${c}`),
  '',
  '■ 수상 내역',
  ...AWARDS.map(a => `- ${awardLine(a)}`)
].join('\n');

// 포스터 색 (레퍼런스 이력서형: 위쪽 주황 띠(이전 포스터의 주황 #E8541E) + 흰 바탕 + 노랑 포인트)
const PC = { top: '#E8541E', band: '#232323', paper: '#FFFFFF', ink: '#222222', sub: '#8C8C8C', line: '#2A2A2A', accent: '#F2B92C', white: '#FFFFFF' };
const POSTER_W = 1080;
const POSTER_H = 1350;
const POSTER_FILE_NAME = '조현준_인스타_포스터.png';
const POSTER_FONT = '"Pretendard Variable", "Pretendard", "Apple SD Gothic Neo", "Noto Sans KR", "Noto Sans CJK KR", "Malgun Gothic", sans-serif';

let posterPhoto = '';   // 이번에 고른 포스터 사진 (data URL). 저장되면 profile/main.posterPhoto로도 들어감
const POSTER_PHOTO_MAX = 720;      // 포스터 사진 긴 변 최대 px (포스터 안 사진 칸보다 충분히 큼)
const POSTER_PHOTO_QUALITY = 0.85;
let posterFile = null;  // 공유용으로 미리 만들어 둔 포스터 PNG (공유 창은 누른 즉시 열어야 해서)

function promoTexts(p) {
  return {
    insta: typeof p.promoInsta === 'string' ? p.promoInsta : DEFAULT_INSTA,
    blog: typeof p.promoBlog === 'string' ? p.promoBlog : DEFAULT_BLOG
  };
}

function textBlock(kind, text, emptyMsg) {
  return text.trim()
    ? `<pre class="promo-text" data-promo-text="${kind}">${escapeHtml(text)}</pre>`
    : `<div class="wp-empty-inline" data-promo-empty="${kind}">${emptyMsg}</div>`;
}

// ---------- 화면 ----------
function tabPromoHtml(p) {
  const { insta, blog } = promoTexts(p);
  return `
    <div class="promo-grid">
      <div class="card">
        <div class="card-header">
          <h2 class="card-title"><span class="card-icon-chip">📱</span>인스타용 프로필</h2>
          <div class="promo-btns">
            <button type="button" class="btn btn-secondary btn-sm" data-pf-action="promo-edit">문구 수정</button>
            <button type="button" class="btn btn-primary btn-sm" data-pf-action="promo-copy-insta" ${insta.trim() ? '' : 'disabled'}>복사</button>
          </div>
        </div>
        ${textBlock('insta', insta, '인스타용 문구가 비어 있어요. "문구 수정"에서 입력하거나 기본 문구를 불러와 주세요.')}
      </div>
      <div class="card promo-poster-card">
        <div class="card-header">
          <h2 class="card-title"><span class="card-icon-chip">🖼️</span>인스타 포스터</h2>
          <div class="promo-btns">
            <button type="button" class="btn btn-secondary btn-sm" data-pf-action="promo-cred-edit">내역 편집</button>
            <label class="btn btn-secondary btn-sm" for="promoPhotoInput">사진 고르기</label>
            <input type="file" id="promoPhotoInput" accept="image/*" hidden>
            <button type="button" class="btn btn-secondary btn-sm" data-pf-action="promo-download">PNG 저장</button>
            <button type="button" class="btn btn-primary btn-sm" data-pf-action="promo-share">공유</button>
          </div>
        </div>
        ${promoLoadError ? `<div class="promo-cred-error" role="alert">${escapeHtml(promoLoadError)}</div>` : ''}
        ${(() => { const c = credentialsOf(p); return c.certs.length + c.careers.length + c.awards.length ? '' : '<div class="wp-empty-inline promo-cred-empty">포스터에 넣을 경력·수상·자격증 내역이 없어요. "내역 편집"에서 추가해 주세요.</div>'; })()}
        <canvas id="promoPoster" class="promo-poster" width="${POSTER_W}" height="${POSTER_H}" aria-label="인스타 포스터 미리보기"></canvas>
        <div class="wp-hint">1080×1350(인스타 4:5) 크기예요. 사진을 안 고르면 프로필 사진을 써요. 고른 사진은 작게 줄여서 저장돼요.<br>"공유"는 휴대폰에서 공유 창을 열어요(포스터 이미지 + 페이지 링크). 공유 창이 없는 환경에서는 링크를 복사해요.</div>
      </div>
    </div>
    <div class="card">
      <div class="card-header">
        <h2 class="card-title"><span class="card-icon-chip">📝</span>블로그용 프로필</h2>
        <div class="promo-btns">
          <button type="button" class="btn btn-secondary btn-sm" data-pf-action="promo-edit">문구 수정</button>
          <button type="button" class="btn btn-primary btn-sm" data-pf-action="promo-copy-blog" ${blog.trim() ? '' : 'disabled'}>복사</button>
        </div>
      </div>
      ${textBlock('blog', blog, '블로그용 글이 비어 있어요. "문구 수정"에서 입력하거나 기본 문구를 불러와 주세요.')}
    </div>`;
}

// ---------- 포스터 그리기 ----------
function loadImage(src) {
  return new Promise((resolve) => {
    if (!src) { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// 폭을 넘으면 글자 크기를 줄여서 한 줄에 맞춤 (그래도 넘치면 끝을 … 처리)
function fitText(ctx, text, x, y, maxW, weight, size, minSize = 18) {
  let s = size;
  ctx.font = `${weight} ${s}px ${POSTER_FONT}`;
  while (ctx.measureText(text).width > maxW && s > minSize) {
    s -= 1;
    ctx.font = `${weight} ${s}px ${POSTER_FONT}`;
  }
  // 가장 작은 글자로도 넘치면 끝을 "…"로 줄여서 포스터 밖으로 나가지 않게
  let t = text;
  if (ctx.measureText(t).width > maxW) {
    while (t.length > 1 && ctx.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    t += '…';
  }
  ctx.fillText(t, x, y);
}

async function ensureFonts() {
  if (!document.fonts || !document.fonts.load) return;
  const sample = [DEFAULT_INSTA, '조현준 역도 코치 경력 수상'].join('');
  try {
    await Promise.race([
      Promise.all(['800', '700', '500'].map(w => document.fonts.load(`${w} 40px "Pretendard Variable"`, sample))),
      new Promise(r => setTimeout(r, 2500))
    ]);
  } catch (e) { /* 글꼴을 못 불러오면 기본 글꼴로 그림 */ }
}

// "현) 2024. 05 ~ 팀크루즈…" / "2026 경기도의장배…"처럼 앞에 날짜가 있으면 날짜와 나머지로 나눔 (글자는 그대로, 위치만 나눠 그림)
const DATE_HEAD = /^((?:[현전]\)\s*)?\d{4}(?:\.\s*\d{1,2})?(?:\s*~\s*(?:\d{4}(?:\.\s*\d{1,2})?)?)?)\s+(\S.*)$/;
function splitDate(line) {
  const m = String(line || '').match(DATE_HEAD);
  return m ? { date: m[1], text: m[2] } : { date: '', text: String(line || '') };
}

// 섹션 제목: 굵은 글씨 + 가로줄 + 끝에 노랑 점 (레퍼런스 형식)
function drawSectionTitle(ctx, label, x, y, right, f = 1) {
  ctx.fillStyle = PC.ink;
  ctx.font = `800 ${Math.round(36 * f)}px ${POSTER_FONT}`;
  ctx.fillText(label, x, y);
  const tw = ctx.measureText(label).width;
  const ly = y - Math.round(12 * f);
  ctx.fillStyle = PC.line;
  ctx.fillRect(x + tw + 24, ly - 1.5, right - (x + tw + 24) - 12, 3);
  ctx.beginPath();
  ctx.arc(right - 4, ly, 11, 0, Math.PI * 2);
  ctx.fillStyle = PC.accent;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = PC.line;
  ctx.stroke();
}

let drawSeq = 0;
async function drawPromoPoster(p, savePhoto = null) {
  const canvas = document.getElementById('promoPoster');
  if (!canvas) return;
  bindPhotoInput(p, savePhoto);
  const seq = ++drawSeq;
  await ensureFonts();
  const img = await loadImage(posterPhoto || p.posterPhoto || p.photo || '');
  if (seq !== drawSeq || !canvas.isConnected) return;
  const ctx = canvas.getContext('2d');
  const W = POSTER_W, H = POSTER_H, PAD = 72, RIGHT = W - PAD;
  const BAND_H = 470;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  // 바탕: 흰색 + 위쪽 주황 띠
  ctx.fillStyle = PC.paper;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = PC.top;
  ctx.fillRect(0, 0, W, BAND_H);

  // 띠 안의 흐린 글자 무늬 (기존 문구 "조현준 PT"를 반복)
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, BAND_H);
  ctx.clip();
  ctx.font = `800 104px ${POSTER_FONT}`;
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.07)';
  const unit = '조현준 PT  ';
  const uw = ctx.measureText(unit).width || 500;
  for (let row = 0, ry = 96; ry < BAND_H + 104; row++, ry += 118) {
    for (let rx = -(row % 2) * uw / 2 - 20; rx < W; rx += uw) ctx.strokeText(unit, rx, ry);
  }
  ctx.restore();

  // 사진 (왼쪽, 띠에 걸쳐서 아래로 내려옴)
  const PX = PAD, PY = PAD, PW = 420, PH = 540;
  ctx.save();
  ctx.beginPath();
  ctx.rect(PX, PY, PW, PH);
  ctx.clip();
  if (img) {
    const scale = Math.max(PW / img.width, PH / img.height);
    const dw = img.width * scale, dh = img.height * scale;
    ctx.drawImage(img, PX + (PW - dw) / 2, PY + (PH - dh) / 2, dw, dh);
  } else {
    // 사진이 없을 때: 노랑 칸 + 성 한 글자
    ctx.fillStyle = PC.accent;
    ctx.fillRect(PX, PY, PW, PH);
    ctx.fillStyle = PC.band;
    ctx.font = `800 200px ${POSTER_FONT}`;
    ctx.textAlign = 'center';
    ctx.fillText('조', PX + PW / 2, PY + PH / 2 + 70);
    ctx.textAlign = 'left';
  }
  ctx.restore();
  ctx.lineWidth = 4;
  ctx.strokeStyle = PC.line;
  ctx.strokeRect(PX + 2, PY + 2, PW - 4, PH - 4);

  // 이름 (띠 오른쪽) + 노랑 점 + 직함
  const NX = PX + PW + 56, NW = RIGHT - NX;
  ctx.fillStyle = PC.accent;
  ctx.beginPath();
  ctx.arc(NX + 4, 256, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PC.white;
  fitText(ctx, '조현준', NX + 26, 370, NW - 26, 800, 150);
  ctx.fillStyle = PC.white;
  fitText(ctx, '역도 코치 · PT', NX + 30, 428, NW - 30, 800, 36);

  // 학력·자격증 (사진 오른쪽, 띠 아래) — 레퍼런스의 소개 칸 자리
  const cred = credentialsOf(p);
  let colEnd = PY + PH;
  if (cred.certs.length) {
    let cy = BAND_H + 76;
    ctx.fillStyle = PC.ink;
    fitText(ctx, CRED_LABELS.certs, NX, cy, NW, 800, 34);
    cy += 56;
    const step = 50;
    cred.certs.forEach(line => {
      ctx.fillStyle = PC.ink;
      ctx.beginPath();
      ctx.arc(NX + 10, cy - 10, 8, 0, Math.PI * 2);
      ctx.fill();
      fitText(ctx, line, NX + 32, cy, NW - 32, 600, 28, 18);
      cy += step;
    });
    colEnd = Math.max(colEnd, cy - step + 12);
  }

  // 경력 · 수상 — 항목이 많으면 아래 띠 위까지 들어가도록 간격·글자를 함께 줄임
  let y = colEnd + 92;
  const bottomLimit = H - PAD - 40;
  const careerRows = Math.ceil(cred.careers.length / 2);
  const awardCols = cred.awards.length > 4 ? 2 : 1;   // 수상이 5개 이상이면 두 칸
  const awardRows = Math.ceil(cred.awards.length / awardCols);
  const needed = (cred.careers.length ? 64 + careerRows * 92 : 0)
    + (cred.careers.length && cred.awards.length ? 60 : 0)
    + (cred.awards.length ? 64 + awardRows * 82 : 0);
  const f = needed > 0 ? Math.max(0.55, Math.min(1, (bottomLimit - y) / needed)) : 1;

  // 경력: 두 칸으로 나눠 날짜(회색) 위, 내용 아래
  if (cred.careers.length) {
    drawSectionTitle(ctx, CRED_LABELS.careers, PAD, y, RIGHT, Math.max(0.8, f));
    y += 64 * f;
    const colW = (RIGHT - PAD) / 2;
    const half = careerRows;
    if (cred.careers.length > 1) {
      ctx.fillStyle = '#D6D6D6';
      ctx.fillRect(PAD + colW - 1, y - 8 * f, 2, careerRows * 92 * f - 20 * f);
    }
    cred.careers.forEach((line, i) => {
      const col = i < half ? 0 : 1;
      const row = col ? i - half : i;
      const x = PAD + col * colW + (col ? 32 : 0);
      const top = y + row * 92 * f;
      const { date, text } = splitDate(line);
      const maxW = colW - 40;
      if (date) {
        ctx.fillStyle = PC.sub;
        fitText(ctx, date, x, top + 26 * f, maxW, 800, Math.round(26 * f), 14);
      }
      ctx.fillStyle = PC.ink;
      fitText(ctx, text, x, top + (date ? 66 : 40) * f, maxW, 600, Math.round(30 * f), 14);
    });
    y += careerRows * 92 * f;
  }

  // 수상: 메달 점 · 연도(회색) · 대회 이름 / 결과
  if (cred.awards.length) {
    if (cred.careers.length) y += 60 * f;
    drawSectionTitle(ctx, CRED_LABELS.awards, PAD, y, RIGHT, Math.max(0.8, f));
    y += 64 * f;
    const dateW = awardCols > 1 ? 88 : 104;
    const awColW = (RIGHT - PAD) / awardCols;
    cred.awards.forEach((a, i) => {
      const col = Math.floor(i / awardRows);
      const top = y + (i % awardRows) * 82 * f;
      const left = PAD + col * awColW + (col ? 24 : 0);
      const colRight = col + 1 < awardCols ? left + awColW - 24 : RIGHT;
      const mx = left + 16, my = top + 22 * f;
      ctx.fillStyle = PC.line;
      ctx.beginPath();
      ctx.arc(mx, my, 17 * f, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = MEDAL_COLOR[a.medal];
      ctx.beginPath();
      ctx.arc(mx, my, 11 * f, 0, Math.PI * 2);
      ctx.fill();
      const { date, text } = splitDate(a.event);
      const tx = left + 50 + (date ? dateW * Math.max(0.75, f) : 0);
      if (date) {
        ctx.fillStyle = PC.sub;
        fitText(ctx, date, left + 50, top + 32 * f, dateW - 12, 800, Math.round(28 * f), 14);
      }
      ctx.fillStyle = PC.ink;
      if (text) fitText(ctx, text, tx, top + 32 * f, colRight - tx, 700, Math.round(30 * f), 14);
      ctx.fillStyle = '#555555';
      if (a.result) fitText(ctx, a.result, tx, top + (text ? 68 : 32) * f, colRight - tx, 600, Math.round(26 * f), 14);
    });
    y += awardRows * 82 * f;
  }

  // 아래 띠
  ctx.fillStyle = '#DDDDDD';
  ctx.fillRect(PAD, H - PAD - 30, W - PAD * 2, 2);
  ctx.fillStyle = PC.accent;
  ctx.beginPath();
  ctx.arc(PAD + 6, H - PAD + 2 - 8, 6, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = PC.ink;
  ctx.font = `800 24px ${POSTER_FONT}`;
  ctx.fillText('조현준 PT', PAD + 22, H - PAD + 2);
  canvas.dataset.ready = '1';
  posterFile = null;
  canvas.toBlob((blob) => {
    if (blob && seq === drawSeq) posterFile = new File([blob], POSTER_FILE_NAME, { type: 'image/png' });
  }, 'image/png');
}

// 고른 사진을 긴 변 720px JPEG로 줄임 (Firestore 문서 한도 1MB 안에 여유 있게 들어가도록)
function shrinkPhoto(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, POSTER_PHOTO_MAX / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(img.width * scale));
      c.height = Math.max(1, Math.round(img.height * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL('image/jpeg', POSTER_PHOTO_QUALITY));
    };
    img.onerror = () => reject(new Error('image'));
    img.src = dataUrl;
  });
}

function bindPhotoInput(p, savePhoto) {
  const input = document.getElementById('promoPhotoInput');
  if (!input || input.dataset.bound) return;
  input.dataset.bound = '1';
  input.addEventListener('change', () => {
    const file = input.files && input.files[0];
    input.value = '';   // 같은 사진을 다시 골라도 동작하도록
    if (!file) return;
    if (!file.type.startsWith('image/')) { showToast('사진 파일을 골라 주세요.'); return; }
    const reader = new FileReader();
    reader.onload = async () => {
      let photo;
      try {
        photo = await shrinkPhoto(reader.result);
      } catch (err) {
        showToast('사진을 읽지 못했어요. 다른 사진을 골라 주세요.');
        return;
      }
      posterPhoto = photo;
      drawPromoPoster(p, savePhoto);
      if (!savePhoto) return;
      savePhoto(photo, () => showToast('포스터 사진을 저장하지 못했어요. 인터넷 연결을 확인한 뒤 다시 골라 주세요.'));
      showToast('포스터 사진을 저장했어요.');
    };
    reader.onerror = () => showToast('사진을 읽지 못했어요. 다른 사진을 골라 주세요.');
    reader.readAsDataURL(file);
  });
}

function downloadPoster() {
  const canvas = document.getElementById('promoPoster');
  if (!canvas || !canvas.dataset.ready) { showToast('포스터를 그리는 중이에요. 잠시 후 다시 눌러 주세요.'); return; }
  canvas.toBlob((blob) => {
    if (!blob) { showToast('포스터를 저장하지 못했어요.'); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = POSTER_FILE_NAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast('포스터 PNG를 저장했어요.');
  }, 'image/png');
}

// ---------- 공유 ----------
// 휴대폰: 기기 공유 창(Web Share API) — 현재 페이지 주소·제목 + (이미지를 같이 보낼 수 있으면) 포스터 PNG
// 공유 창이 없는 환경(대부분의 PC): 현재 페이지 링크 복사
async function copyLink(url) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch (e) { /* 아래 방법으로 다시 시도 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = url;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (e) {
    return false;
  }
}

async function sharePromo() {
  const url = window.location.href;
  const title = document.title;
  if (navigator.share) {
    const data = { title, url };
    if (posterFile && navigator.canShare && navigator.canShare({ files: [posterFile] })) data.files = [posterFile];
    try {
      await navigator.share(data);
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;   // 사용자가 공유 창을 닫음
      // 그 밖의 실패는 링크 복사로
    }
  }
  const ok = await copyLink(url);
  showToast(ok ? '링크가 복사되었습니다.' : '링크를 복사하지 못했어요. 주소창의 주소를 직접 복사해 주세요.');
}

// ---------- 문구 수정 ----------
function openPromoForm(p, save) {
  const { insta, blog } = promoTexts(p);
  openFormModal({
    title: '홍보 문구 수정',
    bodyHtml: `
      <div class="form-section">
        <label class="field-label" for="promoInstaInput">인스타용 프로필</label>
        <textarea id="promoInstaInput" class="textarea promo-textarea" maxlength="2200">${escapeHtml(insta)}</textarea>
      </div>
      <div class="form-section">
        <label class="field-label" for="promoBlogInput">블로그용 프로필</label>
        <textarea id="promoBlogInput" class="textarea promo-textarea promo-textarea-lg" maxlength="5000">${escapeHtml(blog)}</textarea>
      </div>
      <div class="wp-hint">"기본 문구 불러오기"를 누르면 경력·수상 내역으로 만든 처음 문구로 돌아가요(저장을 눌러야 반영).</div>`,
    actions: [
      { label: '기본 문구 불러오기', className: 'btn-ghost', alignLeft: true, onClick: () => {
        document.getElementById('promoInstaInput').value = DEFAULT_INSTA;
        document.getElementById('promoBlogInput').value = DEFAULT_BLOG;
      } },
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      { label: '저장', className: 'btn-primary', onClick: async (btn) => {
        if (btn) btn.disabled = true;
        await save({
          promoInsta: document.getElementById('promoInstaInput').value.replace(/\s+$/, ''),
          promoBlog: document.getElementById('promoBlogInput').value.replace(/\s+$/, '')
        });
        closeFormModal();
        showToast('홍보 문구를 저장했습니다.');
      } }
    ]
  });
}

// ---------- 포스터 내역 편집 (학력·자격증 / 경력 / 수상: 추가·수정·삭제) ----------
function openCredentialsForm(p, save) {
  const draft = JSON.parse(JSON.stringify(credentialsOf(p)));

  // 지금 입력칸 값을 draft에 옮김 (항목 추가·삭제로 다시 그리기 전에)
  const readInputs = (body) => {
    ['certs', 'careers'].forEach(k => {
      body.querySelectorAll(`[data-cred="${k}"]`).forEach(inp => { draft[k][Number(inp.dataset.i)] = inp.value; });
    });
    body.querySelectorAll('[data-cred-award]').forEach(row => {
      const i = Number(row.dataset.i);
      draft.awards[i] = {
        medal: row.querySelector('[data-aw="medal"]').value,
        event: row.querySelector('[data-aw="event"]').value,
        result: row.querySelector('[data-aw="result"]').value
      };
    });
  };

  const sectionHtml = (k) => {
    const list = draft[k];
    const full = list.length >= CRED_LIMITS[k];
    const rows = list.map((v, i) => (k === 'awards' ? `
      <div class="promo-cred-row award" data-cred-award data-i="${i}">
        <select class="select" data-aw="medal" aria-label="메달">${MEDALS.map(m => `<option value="${m}" ${v.medal === m ? 'selected' : ''}>${MEDAL_LABEL[m]}</option>`).join('')}</select>
        <input type="text" class="input" data-aw="event" maxlength="60" value="${escapeHtml(v.event)}" placeholder="대회 이름 (예: 2026 고성 전국 생활 체육 역도 대회)">
        <input type="text" class="input" data-aw="result" maxlength="60" value="${escapeHtml(v.result)}" placeholder="결과 (예: -95 종합 은메달)">
        <button type="button" class="btn btn-ghost btn-sm" data-cred-del="awards" data-i="${i}" aria-label="삭제">✕</button>
      </div>` : `
      <div class="promo-cred-row">
        <input type="text" class="input" data-cred="${k}" data-i="${i}" maxlength="60" value="${escapeHtml(v)}" placeholder="${k === 'certs' ? '예: 생활 체육 지도자 2급 보디빌딩' : '예: 현) 2025. 12 ~ 에이드 송도 코치'}">
        <button type="button" class="btn btn-ghost btn-sm" data-cred-del="${k}" data-i="${i}" aria-label="삭제">✕</button>
      </div>`)).join('');
    return `
      <div class="form-section promo-cred-section">
        <div class="promo-cred-head">
          <label class="field-label" style="margin:0;">${CRED_LABELS[k]} <span class="text-muted">${list.length}/${CRED_LIMITS[k]}</span></label>
          <button type="button" class="btn btn-secondary btn-sm" data-cred-add="${k}" ${full ? 'disabled' : ''}>+ 추가</button>
        </div>
        ${rows || `<div class="wp-empty-inline">아직 등록된 ${CRED_LABELS[k]} 내역이 없어요.</div>`}
      </div>`;
  };
  const bodyInner = () => `${['certs', 'careers', 'awards'].map(sectionHtml).join('')}
    <div class="wp-hint">수상은 위에 있는 것부터 포스터에 크게 보여요. 새 수상은 맨 위에 추가돼요. 항목이 많으면 포스터 글자가 조금 작아져요.<br>"저장"을 눌러야 포스터에 반영돼요.</div>`;

  openFormModal({
    title: '포스터 내역 편집',
    bodyHtml: `<div id="promoCredBody">${bodyInner()}</div>`,
    actions: [
      { label: '취소', className: 'btn-secondary', onClick: closeFormModal },
      { label: '저장', className: 'btn-primary', onClick: async (btn) => {
        const body = document.getElementById('promoCredBody');
        readInputs(body);
        const clean = {
          certs: draft.certs.map(s => String(s).trim()).filter(Boolean),
          careers: draft.careers.map(s => String(s).trim()).filter(Boolean),
          awards: draft.awards.map(a => ({ medal: a.medal, event: String(a.event).trim(), result: String(a.result).trim() }))
            .filter(a => a.event || a.result)
        };
        if (clean.awards.some(a => !a.event)) { showToast('수상의 대회 이름을 입력해 주세요.'); return; }
        if (btn) btn.disabled = true;
        closeFormModal();
        // 성공 안내를 먼저 띄우고, 실패하면 실패 안내가 그 위에 덮어씀 (실패가 빨리 와도 묻히지 않게)
        showToast('포스터 내역을 저장했어요.');
        await save({ posterCredentials: clean }, () => showToast('포스터 내역을 저장하지 못했어요. 인터넷 연결을 확인한 뒤 다시 저장해 주세요.'));
      } }
    ],
    onMount: (body) => {
      const wrap = body.querySelector('#promoCredBody');
      const rerender = () => { wrap.innerHTML = bodyInner(); };
      wrap.addEventListener('click', (e) => {
        const add = e.target.closest('[data-cred-add]');
        if (add) {
          readInputs(wrap);
          const k = add.dataset.credAdd;
          if (draft[k].length >= CRED_LIMITS[k]) return;
          if (k === 'awards') draft.awards.unshift({ medal: 'gold', event: '', result: '' });
          else draft[k].push('');
          rerender();
          const target = k === 'awards' ? wrap.querySelector('[data-cred-award][data-i="0"] [data-aw="event"]') : wrap.querySelector(`[data-cred="${k}"][data-i="${draft[k].length - 1}"]`);
          if (target) target.focus();
          return;
        }
        const del = e.target.closest('[data-cred-del]');
        if (del) {
          readInputs(wrap);
          const k = del.dataset.credDel;
          const i = Number(del.dataset.i);
          const item = draft[k][i];
          const label = k === 'awards' ? `${item.event} ${item.result}`.trim() : String(item).trim();
          const removeIt = () => { draft[k].splice(i, 1); rerender(); };
          if (!label) { removeIt(); return; }   // 빈 칸은 바로 지움
          openConfirmModal('이 항목을 삭제할까요?', `${CRED_LABELS[k]}: ${label}\n"저장"을 눌러야 포스터에 반영돼요.`, '삭제', 'btn-danger', removeIt);
        }
      });
    }
  });
}

// profile.js의 클릭 처리에서 호출. 처리했으면 true
function handlePromoAction(action, p, save) {
  const { insta, blog } = promoTexts(p);
  switch (action) {
    case 'promo-copy-insta': copyToClipboard(insta, '인스타용 문구를 복사했어요.'); return true;
    case 'promo-copy-blog': copyToClipboard(blog, '블로그용 글을 복사했어요.'); return true;
    case 'promo-edit': openPromoForm(p, save); return true;
    case 'promo-cred-edit': openCredentialsForm(p, save); return true;
    case 'promo-download': downloadPoster(); return true;
    case 'promo-share': sharePromo(); return true;
    default: return false;
  }
}

function resetPromoState() { posterPhoto = ''; posterFile = null; }

export { DEFAULT_CREDENTIALS, DEFAULT_INSTA, DEFAULT_BLOG, tabPromoHtml, drawPromoPoster, handlePromoAction, resetPromoState, setPromoLoadError };
