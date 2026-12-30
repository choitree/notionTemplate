/** 가맹점 묶음 키와 카테고리 추측 */

// 가맹점 이름 규칙 (앞에 있을수록 우선)
export const RULES: [string, RegExp][] = [
  ['주유비', /주유|칼텍스|sk에너지|s-oil|에쓰오일|오일뱅크|알뜰주유|충전소|전기차충전|costco gas|gas station|\bfuel\b|\bshell\b|chevron|exxon|\bmobil\b|\bbp\b|\barco\b|valero|speedway|sunoco|circle k|\b76\b|marathon petro|phillips 66|conoco|quiktrip|racetrac|sheetz|kwik trip|chargepoint|electrify america|supercharger|evgo/i],
  ['가스비', /도시가스|가스공사|삼천리|예스코|코원에너지|socalgas|southern california gas|national grid|nicor|peoples gas|washington gas|piedmont natural|atmos energy|\bspire\b|columbia gas|natural gas/i],
  ['전기비', /한전|한국전력|전기요금|pg&e|pacific gas|edison|\bsce\b|con ?ed|duke energy|dominion energy|xcel|ladwp|pseg|\bfpl\b|florida power|georgia power|ameren|eversource|entergy|\baps\b|\bsrp\b|electric|power co/i],
  ['수도비', /수도|상수도|수자원|\bwater\b|sewer/i],
  ['렌트', /\brent\b|property manag|apartments|leasing office/i],
  ['관리비', /관리비|관리사무소|\bhoa\b|homeowners/i],
  ['통신비', /skt|sk텔레콤|케이티|lg\s?u\+|유플러스|lgu|알뜰폰|통신|인터넷요금|sk브로드밴드|verizon|at&t|\batt\b|t-mobile|tmobile|sprint|comcast|xfinity|spectrum|cox comm|optimum|frontier comm|google \*?fi|mint mobile|visible|cricket wireless|metro by|boost mobile|us mobile|starlink|\binternet\b/i],
  ['보험료', /보험|화재|생명|손해|geico|state farm|progressive ins|allstate|liberty mutual|farmers ins|usaa|nationwide|lemonade|insurance/i],
  ['항공', /항공|대한항공|아시아나|제주항공|진에어|티웨이|에어부산|이스타|에어서울|파라타|delta air|united air|american air|aa\.com|southwest|jetblue|alaska air|spirit air|frontier air|hawaiian air|korean air|air canada|lufthansa|british airways|airlines?\b|airways/i],
  ['숙박', /호텔|모텔|리조트|펜션|게스트하우스|숙박|에어비앤비|airbnb|vrbo|agoda|아고다|booking\.com|부킹|야놀자|여기어때|hotels\.com|expedia|priceline|marriott|hilton|hyatt|\bihg\b|holiday inn|sheraton|westin|hampton inn|best western|motel|hotel|\binn\b|resort|lodging/i],
  ['외식/카페', /스타벅스|starbucks|커피|카페|cafe|café|투썸|이디야|메가엠지씨|메가커피|빽다방|컴포즈|폴바셋|배달의민족|배민|요기요|쿠팡이츠|맥도날드|버거|롯데리아|치킨|피자|베이커리|파리바게뜨|뚜레쥬르|식당|음식|분식|김밥|국밥|고기|횟집|주점|호프|레스토랑|uber\s*\*?\s*eats|doordash|grubhub|postmates|seamless|mcdonald|chipotle|dunkin|panera|subway|taco bell|chick-fil-a|in-n-out|in n out|shake shack|wendy|burger|domino|pizza|papa john|five guys|panda express|sweetgreen|\bcava\b|blue bottle|peet|philz|dutch bros|tim hortons|kfc|restaurant|grill|kitchen|bistro|diner|coffee|bakery|\bbar\b|\bpub\b|tavern|brewing|sushi|ramen|bbq|taqueria|\btst\s*\*|eatery|\bdeli\b|boba|\btea\b/i],
  ['식비', /이마트|홈플러스|롯데마트|코스트코|트레이더스|하나로|마트|슈퍼|컬리|쿠팡프레시|정육|청과|시장|반찬|gs더프레시|노브랜드|whole ?foods|wholefds|trader joe|safeway|kroger|costco|instacart|albertsons|\bvons\b|ralphs|publix|\baldi\b|sprouts|h ?mart|99 ranch|wegmans|\bheb\b|h-e-b|stop & shop|giant food|food lion|harris teeter|meijer|smart & final|grocery|supermarket|amazon fresh|\bmarket\b/i],
  ['생활용품', /다이소|올리브영|생활|무인양품|이케아|ikea|세탁|home depot|lowe'?s|bed bath|container store|laundry|dry clean/i],
  ['교통', /택시|카카오t|카카오모빌리티|티머니|t-money|교통|코레일|ktx|srt|지하철|버스|고속|하이패스|도로공사|주차|쏘카|그린카|따릉이|\buber\b|\blyft\b|\bmta\b|\bbart\b|clipper|transit|parking|parkmobile|spothero|\btoll|e-?zpass|fastrak|sunpass|amtrak|greyhound|zipcar|hertz|\bavis\b|enterprise rent|budget rent|national car|\bturo\b|caltrain|metro/i],
  ['의료', /병원|의원|약국|치과|한의원|안과|피부과|내과|정형외과|이비인후과|소아과|의료|\bcvs\b|walgreens|rite aid|pharmacy|clinic|medical|dental|\bdds\b|hospital|urgent care|kaiser|one medical|optometr|labcorp|quest diag/i],
  ['문화/여가', /cgv|메가박스|롯데시네마|넷플릭스|netflix|유튜브|youtube|멜론|지니|스포티파이|spotify|디즈니|disney|티빙|웨이브|왓챠|쿠팡플레이|교보문고|yes24|알라딘|영풍|공연|전시|티켓|인터파크|헬스|피트니스|수영|골프|볼링|노래|pc방|hulu|\bhbo\b|max\.com|paramount|peacock|apple music|itunes|audible|kindle|\bamc\b|regal|cinemark|fandango|ticketmaster|stubhub|eventbrite|steam|playstation|xbox|nintendo|twitch|patreon|equinox|planet fitness|24 hour fitness|la fitness|crunch fit|orangetheory|peloton|classpass|museum|\bzoo\b|golf|bowling/i],
  ['쇼핑', /쿠팡|11번가|g마켓|지마켓|옥션|위메프|티몬|ssg|무신사|29cm|지그재그|에이블리|네이버페이|스마트스토어|백화점|아울렛|유니클로|uniqlo|자라|\bzara\b|h&m|나이키|nike|아디다스|adidas|이랜드|오늘의집|amazon|amzn|target|best buy|ebay|etsy|macy|nordstrom|tj ?maxx|marshalls|\bross\b|old navy|\bgap\b|apple store|apple\.com|walmart|wal-mart|kohl|sephora|ulta|shein|temu|wayfair/i],
  ['교육', /학원|교습|과외|인강|클래스101|유데미|udemy|교육|tuition|university|college|coursera|masterclass|duolingo/i],
  ['경조사', /축의|조의|부의|경조|donation|charity|gofundme|red cross|church|tithe/i],
  ['수수료', /foreign transaction fee|해외이용수수료|해외 수수료|atm fee|service fee|late fee|annual fee|연회비/i],
];

// 카드사가 붙인 분류 → 이 앱의 카테고리 (가맹점 규칙으로 못 찾을 때)
export const ISSUER_RULES: [string, RegExp][] = [
  ['주유비', /\bgas(oline)?\b|fuel|service station/i],
  ['항공', /airline|airfare|air travel/i],
  ['숙박', /lodging|hotel|motel/i],
  ['외식/카페', /restaurant|dining|food ?& ?drink|fast food|\bbar\b|cafe|coffee/i],
  ['식비', /grocer|supermarket|warehouse/i],
  ['교통', /transportation|taxi|parking|toll|transit|rideshare|car rental|auto rental|travel/i],
  ['의료', /health|medical|pharmac|drug|dental|vision/i],
  ['문화/여가', /entertainment|movie|theat|music|stream|recreation|sport|fitness|amusement/i],
  ['통신비', /phone|cable|internet|telecom|communication/i],
  ['보험료', /insurance/i],
  ['교육', /education|tuition/i],
  ['경조사', /gift|donation|charit/i],
  ['수수료', /\bfees?\b|interest charge|adjustment/i],
  ['생활용품', /home improvement|household|personal care|\bhome\b/i],
  ['쇼핑', /merchandise|shopping|department|retail|clothing|electronics|general merch/i],
];

/** 카드 파일 안의 카드 대금 납부 행 */
export const PAYMENT = /\bpayments?\b|autopay|auto[- ]?pmt|\bpymt\b|e-?payment|thank you|online pmt|mobile pmt|ach pmt|카드\s*대금|결제\s*대금|대금\s*결제|선결제|즉시\s*결제|가상계좌\s*입금/i;
/** 은행 파일 안의 카드 대금 출금 */
export const CARD_PAYMENT = new RegExp(
  [
    '카드\\s*(대금|결제|출금)',
    '^(신한|삼성|현대|국민|kb|롯데|하나|우리|bc|비씨|nh|농협)\\s*카드$',
    '카드론|결제대금',
    '(amex|american express|chase|citi|capital one|discover|apple ?card|applecard|gs bank|goldman sachs|barclay|synchrony|bank of america|wells fargo card|us bank card|credit ?c(ar)?d|crd).{0,30}(pmt|payment|autopay|epay|e-pay)',
    '(pmt|payment|autopay|epay).{0,20}(amex|american express|chase card|citi card|capital one|discover|apple ?card)',
  ].join('|'),
  'i',
);
/** 계좌 간 이동·환전으로 보이는 내용 */
export const TRANSFER_HINT = /이체|송금|환전|transfer|xfer|zelle|wire|remittance|wise\b|exchange/i;
export const REFUND = /refund|return|reversal|credit adj|cancel|취소|환불|반품/i;
export const PAYROLL = /급여|월급|상여|payroll|direct dep|salary|paycheck|\badp\b|gusto|paychex/i;
export const DEPOSIT = /payroll|direct dep|salary|paycheck|\bdeposit\b|zelle from|transfer from|interest paid|cashout/i;

// 결제 대행 접두어·은행 거래 설명 접두어
const PREFIX =
  /^(?:(?:sq|tst|py|sp|pp|paypal|dd|ddr|in|cke|bt|ckc)\s*\*\s*)|^(?:purchase authorized on|recurring payment authorized on|purchase return authorized on|pos purchase|pos debit|debit card purchase|checkcard|check card|ach debit|ach credit|purchase)\s+/i;

/** 가맹점 묶음 키: 매장 번호·날짜·결제대행 접두어를 빼고 앞 두 단어 */
export function merchantKey(memo: string): string {
  const raw = String(memo ?? '').trim();
  let s = raw.toLowerCase();
  for (let i = 0; i < 3; i++) s = s.replace(PREFIX, '').trim();
  s = s
    .replace(/[*#]/g, ' ')
    .replace(/\S*\d\S*/g, ' ')
    .replace(/[^\p{L}\p{N}&' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const key = s.split(' ').slice(0, 2).join(' ');
  return key || raw.toLowerCase();
}

export type GuessSource = 'rule-user' | 'rule-learned' | 'merchant' | 'issuer' | 'none';

/**
 * 카테고리 추측 (카테고리 이름 반환)
 * learned: `${flow}|${merchantKey}` → 카테고리 이름 (사용자가 전에 고른 것)
 */
export function guessCategory(
  memo: string,
  flow: 'expense' | 'income',
  issuerCategory: string,
  learned?: Map<string, { category: string; source: 'user' | 'learned' }>,
): { category: string; source: GuessSource } {
  const hit = learned?.get(`${flow}|${merchantKey(memo)}`);
  if (hit) return { category: hit.category, source: hit.source === 'user' ? 'rule-user' : 'rule-learned' };
  if (flow === 'income') return { category: PAYROLL.test(memo) ? '급여' : /interest|이자|dividend|배당/i.test(memo) ? '이자·배당' : '기타수입', source: 'merchant' };
  for (const [cat, re] of RULES) if (re.test(memo)) return { category: cat, source: 'merchant' };
  if (issuerCategory) for (const [cat, re] of ISSUER_RULES) if (re.test(issuerCategory)) return { category: cat, source: 'issuer' };
  return { category: '기타', source: 'none' };
}
