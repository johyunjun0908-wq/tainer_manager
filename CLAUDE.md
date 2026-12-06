# 트레이너 통합 관리 사이트 — 작업 안내 (Claude용)

프리랜서 트레이너가 쓰는 개인 업무 관리 웹사이트. GitHub Pages로 호스팅하고, 빌드 과정 없이 파일 그대로 서비스한다.
전체 배경과 남은 단계(3~8단계) 요구사항은 `docs/00_인수인계.md`, 색·폰트 규칙은 `docs/00_디자인가이드.txt`.

## 파일 구조
| 파일 | 내용 |
|---|---|
| `index.html` | 화면 구조(HTML)만. `css/styles.css`와 `js/app.js`를 불러옴 |
| `css/styles.css` | 전체 스타일 (디자인 가이드의 CSS 변수와 공통 클래스) |
| `js/firebase.js` | `FIREBASE_CONFIG` + Firebase 초기화 + 공통 저장 모듈 `db` |
| `js/constants.js` | `MENUS`, `COLLECTIONS`, 데이터 기본값(`COLLECTION_DEFAULTS`), `normalizeRecord`, `generateId` |
| `js/ui.js` | 확인 창(`openConfirmModal`), 입력 창(`openFormModal`/`closeFormModal`), 토스트, 저장 상태, 날짜 도우미, 복사 |
| `js/app.js` | 시작점. 사이드바·메뉴 이동, 로그인, 로그인 후 데이터 구독 시작 |
| `js/rangeLoader.js` | 쌓이는 데이터용 공통 불러오기 `createRangedCollection` (최근 3개월 + "이전 데이터 불러오기" 3개월씩 + 예전 달 자동) |
| `js/backup.js` | 전체 데이터 백업·복원 (사이드바 하단 "데이터 백업"), 마지막 백업 날짜는 `appMeta/backup` |
| `js/workout.js` | 운동 메뉴(기존 역도 매니저 그대로) + 휴식 타이머 |
| `js/workplaces.js` | 근무지 메뉴(목록·상세 / 주간 시간표 / 근무 기록 / 월별 요약·정산) |
| `js/members.js` | 회원관리 메뉴(목록 / 상세 탭: 기본 정보·결제 이력·출석 기록·수업 기록·체성분·주요 기록). 회원 집계값은 `computeMemberAggregate`로 다시 계산 |
| `js/schedule.js` | 일정관리 메뉴(월간/주간/일간 캘린더). 근무는 시간표에서 화면에만 생성, PT 상태 변경은 `buildPtOps`(일정·출석·회원·근무 기록 수업 수를 한 번에), 근무 완료는 `completeWork` |
| `js/ledger.js` | 가계부 메뉴. 내역을 바꿀 땐 반드시 `writeTx`(또는 `monthSummaryOps`를 같은 일괄 쓰기에 넣기)로 → 월별 합계(`ledgerMonthly`)가 같이 갱신됨. 회원 결제 연동은 `buildPaymentTxOps` |
| `js/profile.js` | 내 정보 메뉴(프로필·자격증·PR·신체 기록·데이터 관리). profile/main은 반드시 `saveProfilePatch`로 저장(customTaskTypes 보존). 운동 기록 → PR 제안은 `checkWorkoutPrs` |
| `js/dashboard.js` | 대시보드(로그인 후 첫 화면). 구독 없이 다른 메뉴가 불러온 데이터만 재사용. 새 메뉴를 만들면 데이터가 바뀔 때 `emitDataChanged()`를 불러야 대시보드가 갱신됨 |
| `js/todo.js` | 할 일 메모(한 줄 추가·완료 체크·삭제만). 일부러 단순하게 유지 — 수정·카테고리·마감일 등은 요청 없이 넣지 않는다 |
| `js/promo.js` | 내 정보 → 홍보 프로필 탭(인스타 문구·블로그 글·인스타 포스터 PNG). 문구는 profile/main의 `promoInsta`/`promoBlog`, 포스터 사진은 `posterPhoto`(720px JPEG data URL), 포스터의 학력·자격증/경력/수상 내역은 `posterCredentials`("내역 편집") — 모두 profile.js의 `saveProfilePatch`로 저장. 경력·수상 원문은 파일 위쪽 상수 — 없는 경력·가격·후기는 넣지 않는다 |
| `manifest.json`, `icons/` | 아이폰 홈 화면 앱 설정·아이콘 (원본 `icons/icon.svg`). 화면 가장자리 요소는 `--safe-top/bottom/left/right` 변수로 노치·홈 바만큼 띄운다 |

- 모두 ES 모듈(`import`/`export`). Firebase SDK v10.12.5는 gstatic CDN에서 import.
- 새 메뉴(회원관리 등)는 `js/members.js`처럼 파일을 새로 만들고, `app.js`의 `switchMainMenu`와 시작 처리(`startAuthenticatedSession`)에 연결한다.
- 다른 파일의 `let` 변수는 import한 쪽에서 값을 바꿀 수 없다. 바꿔야 하면 그 변수를 가진 파일에 함수를 만들어 export한다 (예: `workout.js`의 `applyRemoteWorkoutState`).

## 절대 규칙
- `js/firebase.js`의 `FIREBASE_CONFIG`(프로젝트 `jjuny-3acdf`)는 절대 바꾸지 않는다. Firebase 요금제 업그레이드·결제 연결 안 함. Storage 안 씀.
- 로그인은 이메일/비밀번호만 (Google 로그인 안 씀).
- 저장은 반드시 `db` 모듈로만 (`load / save / remove / batchWrite / subscribe / loadWhere / subscribeWhere`). 저장 시 `db.save(...).catch(() => {})`처럼 기다리지 않음.
- 데이터 경로: `users/{uid}/{컬렉션}/{문서}`. 컬렉션 이름은 `COLLECTIONS` 상수 기준.
- 기존 기능(디자인, 사이드바, 로그인, 운동, 근무지)은 지우거나 바꾸지 않는다. 요청받은 기능만 추가.
- 삭제는 항상 `openConfirmModal`로 확인 (브라우저 alert/confirm 금지).
- PC와 모바일(768px 이하) 모두 확인.
- 계속 쌓이는 데이터(근무 기록, PT 일정·출석·수업 기록·결제·가계부 등)는 반드시 `createRangedCollection`으로: 최근 3개월만 구독 + 화면에 "이전 데이터 불러오기" 버튼(지금 몇 월부터 불러왔는지 표시) + 월 이동 시 `ensureMonth`. 개수가 적은 데이터(근무지·시간표·회원 목록)는 전체 구독.
  - 참고 구현: `workplaces.js`의 `wpLogs`, `wpLoadEarlierBar`, `ensureLogMonthLoaded`.
  - 일부만 불러온 데이터를 "전부" 지워야 할 때(예: 근무지 삭제 시 근무 기록)는 `db.loadWhere`로 전체를 조회해서 지운다.

- 새 컬렉션은 `constants.js`의 `COLLECTIONS`에 추가하면 전체 백업에 자동 포함된다. `backup.js`의 `COLLECTION_LABELS`에 한글 이름도 추가.
- 로그아웃은 signOut 후 페이지를 새로 불러온다(`app.js`). 화면에 이전 사용자 데이터가 남지 않게 하기 위함.
- 운동 데이터 첫 구독에서 캐시가 준 "문서 없음"(`meta.fromCache`)으로는 기본값을 저장하지 않는다(서버 데이터 덮어쓰기 방지).
- 단계가 끝날 때마다 `docs/00_인수인계.md`(완료된 단계, 컬렉션 표)를 최신으로 고쳐서 같이 커밋한다.

## 테스트
- 커밋 전 브라우저 테스트(가짜 Firebase)로 확인한다. `tests/fake/`에 Firebase App·Auth·Firestore 가짜 모듈이 있고,
  Playwright로 gstatic 주소 요청을 이 파일들로 바꿔치기해서 실행한다 (`tests/todo_test.py`: 할 일 메모 테스트, `tests/promo_test.py`: 홍보 프로필 탭 테스트, `tests/final_test.py`: 8단계 전체 점검(새로고침 유지·두 기기 동기화·로그아웃·연동·이전 데이터·백업 복원·모바일·연결 실패 안내·새 기기 덮어쓰기 방지), `tests/dashboard_test.py`: 대시보드 테스트(이전 버전 폴더를 3번째 인자로 주면 읽기 횟수 비교), `tests/profile_test.py`: 내 정보 테스트, `tests/ledger_test.py`: 가계부 테스트, `tests/schedule_test.py`: 일정관리 테스트, `tests/pwa_test.py`: 홈 화면 앱·노치 대응 테스트, `tests/members_test.py`: 회원관리 테스트, `tests/feature_test.py`: 이전 데이터 불러오기·백업·복원 테스트, `tests/compare_test.py`: 파일 분리 때 원본 단일 파일과 화면을 비교하는 데 썼던 것).

## 사용자와 작업 방식
- 사용자는 코드를 직접 다루지 않는다. 설명은 한국어로 쉽게, 바뀐 점과 확인할 순서만 짧게.
