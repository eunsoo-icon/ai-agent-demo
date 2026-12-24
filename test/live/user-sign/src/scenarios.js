// What the User presses, in order. `item` is the A2-06 question it answers (docs/requirements.md).
export const SCENARIOS = [
  { id: 'A', item: '⑥', title: '가스 없이 스왑: 이 요청에만 서명', plan: 'swap', mode: 'auth', gas: false, help: '우리 화면에서 확인하면 브라우저가 이 요청 하나에만 서명합니다. 서버는 전달만 합니다.' },
  { id: 'B', item: '③ ⑥', title: '가스 없이 허가 + 스왑을 한 번에', plan: 'approve-swap', mode: 'auth', gas: false, help: '두 거래를 하나로 묶습니다. 확인은 한 번입니다.' },
  { id: 'C', item: '⑥', title: '가스 없이 스왑: 로그인 권한을 서버에 넘김', plan: 'swap', mode: 'jwt', gas: false, help: '서버가 로그인 토큰으로 대신 서명합니다. 되는지만 비교하려는 방식입니다.' },
  { id: 'D', item: '①', title: 'Privy 창으로 스왑', plan: 'swap', mode: 'wallet', ui: true, gas: true, help: 'Privy 창이 뜹니다. 내용을 이해할 수 있는지 봐 주세요.' },
  { id: 'E', item: '②', title: 'Privy 창 없이 스왑', plan: 'swap', mode: 'wallet', ui: false, gas: true, help: '우리 화면에서만 확인합니다. Privy 창이 뜨면 안 됩니다.' },
  { id: 'F', item: '③', title: 'Privy 창으로 허가 + 스왑', plan: 'approve-swap', mode: 'wallet', ui: true, gas: true, help: '창이 몇 번 뜨는지 자동으로 셉니다.' },
  { id: 'G', item: '⑤', title: 'Privy 창에서 거절', plan: 'swap', mode: 'wallet', ui: true, gas: true, expect: 'refuse', help: 'Privy 창에서 승인하지 말고 취소나 거절을 누르세요.' },
  { id: 'H', item: '⑤', title: 'Privy 창 닫기', plan: 'swap', mode: 'wallet', ui: true, gas: true, expect: 'refuse', help: 'Privy 창을 X 로 닫으세요. X 가 없으면 창 바깥을 누르세요.' },
  { id: 'I', item: '⑤', title: '창을 띄운 채 만료 넘기기', plan: 'swap', mode: 'wallet', ui: true, short: true, gas: true, expect: 'observe', help: '견적은 20초입니다. Privy 창이 뜨면 30초 기다렸다가 승인하세요.' },
  { id: 'J', item: '⑤', title: '서명은 브라우저, 전송은 서버', plan: 'swap', mode: 'sign', ui: false, gas: true, help: '서버가 내용과 만료를 확인하고 나서 보냅니다.' },
]

/** Run without asking: each must be refused. */
export const CHECKS = [
  { id: 'X1', title: '만료된 견적을 우리 서버가 거절', plan: 'swap', mode: 'auth', short: true, wait: true },
  ...[[5, '5초'], [30, '30초'], [60, '1분'], [300, '5분'], [3600, '1시간']].map(([late, label]) => (
    { id: `X2-${late}`, title: `만료된 지 ${label} 지난 서명을 Privy 가 거절`, plan: 'swap', mode: 'auth', probe: 'expired', late }
  )),
  { id: 'X3', title: '서명한 뒤 바뀐 거래를 Privy 가 거절', plan: 'swap', mode: 'auth', probe: 'tampered' },
]
