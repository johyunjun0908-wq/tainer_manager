// 공통 상수 · 메뉴 목록 · 데이터 기본값(스키마)


// =========================================================================
// 1. CONSTANTS, MENU REGISTRY & SCHEMA DEFINITIONS
// =========================================================================
const LEGACY_LOCAL_KEY = 'chj_weightlifting_manager_v1';
const SIDEBAR_COLLAPSE_KEY = 'trainer_sidebar_collapsed_v1';

const MENUS = {
  dashboard: { title: '대시보드' },
  schedule: { title: '일정관리' },
  workplaces: { title: '근무지' },
  members: { title: '회원관리' },
  workout: { title: '운동' },
  finance: { title: '가계부' },
  profile: { title: '내 정보' },
  todo: { title: '할 일 메모' }
};

const COLLECTIONS = {
  workplaces: 'workplaces',
  workShifts: 'workShifts',
  workLogs: 'workLogs',
  members: 'members',
  payments: 'payments',
  sessions: 'sessions',               // 출석 기록 (4단계 일정관리와 연동)
  lessonLogs: 'lessonLogs',           // 회원 수업 기록 (운동·중량·세트×횟수·컨디션·피드백)
  memberBodyRecords: 'memberBodyRecords', // 회원 체성분 (bodyRecords는 6단계 트레이너 본인용)
  schedules: 'schedules',
  transactions: 'transactions',       // 가계부 수입·지출 내역
  ledgerMonthly: 'ledgerMonthly',     // 가계부 월별 합계 (문서 id = YYYY-MM). 12개월 추이를 적은 읽기로 보여주기 위함
  recurringItems: 'recurringItems',   // 가계부 정기 항목 (매달 자동 생성)
  ledgerSettings: 'ledgerSettings',   // 가계부 설정 (문서 main: 직접 추가·수정한 분류)
  todos: 'todos',                     // 할 일 메모 (한 줄 메모 + 완료 여부)
  profile: 'profile',
  certificates: 'certificates',
  prRecords: 'prRecords',
  bodyRecords: 'bodyRecords',
  workoutData: 'workoutData',
  appMeta: 'appMeta' // 앱 관리용(마지막 백업 날짜 등). 전체 백업 대상에서는 제외
};

const SCHEMA_VERSIONS = {
  workplaces: 2,
  workShifts: 2,
  workLogs: 2,
  members: 1,
  payments: 1,
  sessions: 1,
  lessonLogs: 1,
  memberBodyRecords: 1,
  schedules: 1,
  transactions: 1,
  ledgerMonthly: 1,
  recurringItems: 1,
  ledgerSettings: 1,
  todos: 1,
  profile: 2,
  certificates: 1,
  prRecords: 1,
  bodyRecords: 1,
  workoutData: 2,
  appMeta: 1
};

function defaultWorkoutState() {
  return {
    id: 'main',
    schemaVersion: SCHEMA_VERSIONS.workoutData,
    version: 2,
    updatedAt: 0,
    settings: {
      startDate: '2026-12-03',
      endDate: '2027-04-30',
      dowSchedule: {
        0: 'rest',
        1: 'snatch',
        2: 'cj',
        3: 'rest',
        4: 'snatch',
        5: 'cj',
        6: 'rest'
      }
    },
    templates: {
      snatch: [
        {
          id: 'snatch_complex',
          name: '스내치 콤플렉스',
          desc: '파워 스내치 1 + 로우행 파워 스내치 1 + 로우행 스퀏 스내치 1',
          category: '메인',
          startWeight: 100,
          currentWeight: 100,
          sets: 4,
          reps: '1+1+1회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'snatch_dead',
          name: '스내치 데드리프트 콤플렉스',
          desc: '슬로우 스내치 데드 2 + 로우행 스내치 데드 2',
          category: '메인',
          startWeight: 130,
          currentWeight: 130,
          sets: 4,
          reps: '2+2회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'back_squat',
          name: '백스쿼트',
          desc: '인상 데이 스쿼트 볼륨',
          category: '스쿼트',
          startWeight: 160,
          currentWeight: 160,
          sets: 3,
          reps: '10회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'ghd_row',
          name: 'GHD 로우',
          desc: '인상 보조운동 · 등/후면 사슬',
          category: '보조',
          startWeight: 90,
          currentWeight: 90,
          sets: 3,
          reps: '6회',
          unit: 'kg',
          progressionDays: 7,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'sots_press',
          name: '소초 프레스',
          desc: '인상 보조운동 · 흉추/오버헤드 안정성',
          category: '보조',
          startWeight: 40,
          currentWeight: 40,
          sets: 3,
          reps: '8회',
          unit: 'kg',
          progressionDays: 7,
          lastWeightChanged: '2026-12-03'
        }
      ],
      cj: [
        {
          id: 'cj_complex',
          name: '클린 & 저크 콤플렉스',
          desc: '파워 클린 1 + 로우행 스퀏 클린 1 + 저크 1',
          category: '메인',
          startWeight: 120,
          currentWeight: 120,
          sets: 4,
          reps: '1+1+1회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'clean_dead',
          name: '클린 데드리프트 콤플렉스',
          desc: '슬로우 클린 데드 2 + 로우행 클린 데드 2',
          category: '메인',
          startWeight: 150,
          currentWeight: 150,
          sets: 4,
          reps: '2+2회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'front_squat',
          name: '프론트 스쿼트',
          desc: '용상 데이 스쿼트 볼륨',
          category: '스쿼트',
          startWeight: 130,
          currentWeight: 130,
          sets: 3,
          reps: '10회',
          unit: 'kg',
          progressionDays: 14,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'ghd_twist',
          name: 'GHD 트위스트 (복근)',
          desc: '용상 보조운동 · 코어 회전 제어',
          category: '보조',
          startWeight: 0,
          currentWeight: 0,
          sets: 3,
          reps: '왕복 10회',
          unit: 'kg',
          progressionDays: 7,
          lastWeightChanged: '2026-12-03'
        },
        {
          id: 'zercher_hold',
          name: '저처 랙 홀드',
          desc: '용상 보조운동 · 흉추/코어 강성',
          category: '보조',
          startWeight: 150,
          currentWeight: 150,
          sets: 3,
          reps: '20초',
          unit: 'kg',
          progressionDays: 7,
          lastWeightChanged: '2026-12-03'
        }
      ],
      warmup: [
        { id: 'wu_thoracic', name: '흉추 신전 홀드', detail: '30초 × 2~3세트' },
        { id: 'wu_9090', name: '다리 90/90 로테이션', detail: '30초 × 2~3세트' },
        { id: 'wu_yt', name: 'Y, T 레이즈', detail: '100개 × 3세트' }
      ],
      cooldown: [
        { id: 'cd_thoracic', name: '흉추 신전 홀드 (마무리)', detail: '30초 × 2~3세트' },
        { id: 'cd_9090', name: '다리 90/90 로테이션 (마무리)', detail: '30초 × 2~3세트' },
        { id: 'cd_yt', name: 'Y, T 레이즈 (마무리)', detail: '100개 × 3세트' }
      ]
    },
    logs: {},
    notes: [
      {
        id: 'note_init_1',
        category: '훈련 피드백',
        text: '12월 3일(목) 인상 데이부터 4~5개월 사이클 스타트! 가볍게 느껴지거나 1~2주 지나면 과감하게 증량 체크하기.',
        pinned: true,
        done: false,
        createdAt: '2026-11-26'
      }
    ]
  };
}

const COLLECTION_DEFAULTS = {
  workplaces: () => ({
    name: '',
    type: '헬스장',
    address: '',
    contactName: '',
    contactPhone: '',
    employmentType: '프리랜서',
    startDate: '',
    status: '근무 중',
    memo: '',
    colorIndex: 1,
    payType: 'hourly',
    hourlyRate: 0,
    sessionRate: 0,
    baseSalary: 0,
    revenuePercent: 0,
    payDay: 25
  }),
  workShifts: () => ({
    workplaceId: '',
    dayOfWeek: 1,
    startTime: '09:00',
    endTime: '18:00',
    taskType: 'PT 수업',
    validFrom: '',
    validTo: '',
    memo: ''
  }),
  workLogs: () => ({
    workplaceId: '',
    date: '',
    startTime: '',
    endTime: '',
    hours: 0,
    tasks: [],
    completedSessions: 0,
    ptRevenue: 0,
    memo: '',
    sourceShiftId: '',
    fromSchedule: false // 일정관리에서 "근무 완료"로 만든 기록이면 true → 그날 완료한 PT 수가 수업 수에 자동 반영
  }),
  members: () => ({
    name: '', phone: '', gender: '', birthDate: '', workplaceId: '', registeredAt: '',
    goal: '', experience: '', cautions: '', memo: '',
    status: 'active',
    // 아래 값은 결제·수업 기록이 바뀔 때 자동으로 다시 계산해 저장 (목록을 빠르게 보여주기 위함)
    totalSessions: 0, usedSessions: 0, remainingSessions: 0, expiresAt: '', lastSessionDate: ''
  }),
  // linkedTransactionId: 5단계 가계부 수입 내역과 연결할 id
  payments: () => ({ memberId: '', workplaceId: '', date: '', productName: '', amount: 0, sessionsAdded: 0, method: '카드', validUntil: '', linkedTransactionId: '', memo: '' }),
  // 출석 기록: 4단계 일정관리에서 PT 수업 완료·노쇼 시 생성 (scheduleId로 일정과 연결)
  sessions: () => ({ memberId: '', workplaceId: '', scheduleId: '', date: '', startTime: '', endTime: '', status: 'attended', lessonLogId: '', content: '', feedback: '' }),
  // exercises: [{ name, weight, sets, reps }]
  lessonLogs: () => ({ memberId: '', workplaceId: '', date: '', sessionId: '', exercises: [], condition: '', feedback: '' }),
  memberBodyRecords: () => ({ memberId: '', date: '', weight: 0, skeletalMuscle: 0, bodyFatPercent: 0, bodyFatMass: 0, memo: '' }),
  // 일정 (4단계). type: pt(PT 수업) / workout(개인 운동) / personal(개인 일정). 근무는 시간표(workShifts)에서 화면에만 자동 생성
  // status(PT): scheduled 예정 / completed 완료 / noshow 노쇼 / canceled 취소. 완료·노쇼면 sessionId(출석 기록)가 있고 잔여 1회 차감됨
  schedules: () => ({ date: '', startTime: '10:00', endTime: '11:00', type: 'pt', title: '', workplaceId: '', memberId: '', status: 'scheduled', memo: '', sessionId: '', lessonLogId: '', repeatGroupId: '' }),
  // source: manual(직접 입력) / payment(회원 결제 자동) / settlement(근무지 입금 확인) / recurring(정기 항목 자동)
  transactions: () => ({ date: '', type: 'income', category: '기타', amount: 0, title: '', method: '계좌이체', workplaceId: '', linkedPaymentId: '', memberId: '', settlementMonth: '', recurringId: '', source: 'manual', memo: '' }),
  ledgerMonthly: () => ({ month: '', income: 0, expense: 0, count: 0, byCategory: {}, byWorkplace: {} }),
  recurringItems: () => ({ title: '', type: 'expense', category: '보험·세금', amount: 0, dayOfMonth: 1, method: '계좌이체', workplaceId: '', memo: '', active: true, startMonth: '', lastGeneratedMonth: '' }),
  ledgerSettings: () => ({ incomeCategories: [], expenseCategories: [] }),
  todos: () => ({ text: '', done: false, doneAt: 0 }),
  // profile/main: customTaskTypes는 근무지 메뉴(업무 종류)가 사용 — 저장할 때 항상 기존 값과 합쳐서 저장
  // photo: 작게 줄인 JPEG data URL (Firebase Storage 안 씀), careers: [{ from, to, workplace, content }], prExercises: PR 종목 목록
  profile: () => ({ displayName: '조현준', roleTitle: '트레이너', bio: '', phone: '', email: '', customTaskTypes: [], photo: '', specialties: '', careers: [], prExercises: [] }),
  certificates: () => ({ name: '', issuer: '', acquiredDate: '', expiryDate: '', memo: '' }),
  // PR 기록: reps = 몇 RM인지 (1, 3, 5 …), source: manual / workout(운동 메뉴 기록에서 자동 제안)
  prRecords: () => ({ exerciseId: '', name: '', weight: 0, reps: 1, unit: 'kg', date: '', memo: '', source: 'manual' }),
  // 트레이너 본인 신체 기록 (회원 체성분은 memberBodyRecords)
  bodyRecords: () => ({ date: '', weight: 0, bodyFatPercent: 0, skeletalMuscle: 0, memo: '' }),
  workoutData: () => defaultWorkoutState()
};

function generateId(prefix = 'item') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

function normalizeRecord(collectionName, raw, docId = null) {
  const now = Date.now();
  const targetVersion = SCHEMA_VERSIONS[collectionName] || 1;
  const source = raw && typeof raw === 'object' ? raw : {};

  if (collectionName === COLLECTIONS.workoutData) {
    const def = defaultWorkoutState();
    return {
      ...def,
      ...source,
      id: docId || source.id || 'main',
      schemaVersion: targetVersion,
      version: 2,
      createdAt: source.createdAt || now,
      updatedAt: Number(source.updatedAt) || 0,
      settings: {
        ...def.settings,
        ...(source.settings || {}),
        dowSchedule: {
          ...def.settings.dowSchedule,
          ...((source.settings && source.settings.dowSchedule) || {})
        }
      },
      templates: {
        snatch: Array.isArray(source.templates?.snatch) ? source.templates.snatch : def.templates.snatch,
        cj: Array.isArray(source.templates?.cj) ? source.templates.cj : def.templates.cj,
        warmup: Array.isArray(source.templates?.warmup) ? source.templates.warmup : def.templates.warmup,
        cooldown: Array.isArray(source.templates?.cooldown) ? source.templates.cooldown : def.templates.cooldown
      },
      logs: source.logs && typeof source.logs === 'object' ? source.logs : {},
      notes: Array.isArray(source.notes) ? source.notes : def.notes
    };
  }

  const defaultFactory = COLLECTION_DEFAULTS[collectionName] || (() => ({}));
  return {
    ...defaultFactory(),
    ...source,
    id: docId || source.id || generateId(collectionName),
    schemaVersion: targetVersion,
    createdAt: source.createdAt || now,
    updatedAt: Number(source.updatedAt) || now
  };
}


export {
  COLLECTIONS,
  LEGACY_LOCAL_KEY,
  MENUS,
  SCHEMA_VERSIONS,
  SIDEBAR_COLLAPSE_KEY,
  defaultWorkoutState,
  generateId,
  normalizeRecord
};
