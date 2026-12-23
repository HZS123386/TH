/* Local demo only: no computed prediction, payment provider or backend. */
(function(root){
  const spreads={
    single:{
      id:'single',count:1,
      name:{zh:'单牌指引',th:'ไพ่ใบเดียวชี้แนวทาง'},
      description:{zh:'围绕一件眼前小事，用一张牌找到此刻可以尝试的角度。',th:'ใช้ไพ่หนึ่งใบมองเรื่องตรงหน้า และหาแนวทางเล็ก ๆ ที่ลองทำได้ตอนนี้'},
      positions:[{zh:'此刻的指引',th:'แนวทางสำหรับตอนนี้'}]
    },
    relationship:{
      id:'relationship',count:3,
      name:{zh:'三张解析牌阵',th:'ผังไพ่สามใบ'},
      description:{zh:'从现状、卡点与建议三个角度，梳理你最在意的事。',th:'มองสถานการณ์ สิ่งที่ติดค้าง และคำแนะนำ เพื่อทำความเข้าใจเรื่องที่คุณใส่ใจ'} ,
      positions:[{zh:'现状',th:'สถานการณ์ตอนนี้'},{zh:'卡点',th:'สิ่งที่ติดค้าง'},{zh:'建议',th:'คำแนะนำ'}]
    },
    decision:{
      id:'decision',count:5,
      name:{zh:'二选一牌阵',th:'ไพ่เปรียบเทียบสองทางเลือก'},
      description:{zh:'把两个方向的吸引与代价放在一起比较，帮助你整理自己的取舍。',th:'เปรียบเทียบสิ่งที่ดึงดูดและสิ่งที่ต้องแลกของสองทางเลือก เพื่อช่วยจัดระเบียบการตัดสินใจของคุณ'},
      positions:[{zh:'当前处境',th:'สถานการณ์ปัจจุบัน'},{zh:'方向一的吸引',th:'สิ่งที่ดึงดูดในทางเลือกแรก'},{zh:'方向一的代价',th:'สิ่งที่ต้องแลกในทางเลือกแรก'},{zh:'方向二的吸引',th:'สิ่งที่ดึงดูดในทางเลือกที่สอง'},{zh:'方向二的代价',th:'สิ่งที่ต้องแลกในทางเลือกที่สอง'}]
    }
  };
  const localized = ([zh, th]) => ({ zh, th });
  const questionSpreads = [
    ['universal', ['万能三牌阵', 'ผังไพ่สามใบแบบอิสระ'], ['围绕你问的这件事，用三张牌从不同角度看看。', 'ใช้ไพ่สามใบมองเรื่องที่คุณถามจากคนละมุม'],
      [['第 1 张', 'ใบที่ 1'], ['第 2 张', 'ใบที่ 2'], ['第 3 张', 'ใบที่ 3']]],
    ['timeline', ['时间流', 'ลำดับเวลา'], ['看这件事过去发生了什么、现在到了哪一步，接下来可能怎么变。', 'ดูว่าเกิดอะไรขึ้นก่อนหน้านี้ ตอนนี้อยู่ตรงไหน และต่อไปอาจเปลี่ยนยังไง'],
      [['过去', 'อดีต'], ['现在', 'ปัจจุบัน'], ['未来', 'แนวโน้มในอนาคต']]],
    ['triangle', ['圣三角', 'สามเหลี่ยม'], ['看事情是怎么开始的、现在是什么情况、接下来可能会怎样。', 'ดูว่าเรื่องนี้เริ่มจากอะไร ตอนนี้เป็นยังไง และต่อไปอาจเกิดอะไรขึ้น'],
      [['问题原因', 'สาเหตุของปัญหา'], ['问题状况', 'สภาพปัญหา'], ['将来结果', 'ผลที่อาจเกิดขึ้น']], 'dip'],
    ['other-perspective', ['他心她心', 'มุมมองของอีกฝ่าย'], ['看对方现在的状态、可能在想什么，以及接下来可能会怎么做。', 'ดูว่าตอนนี้อีกฝ่ายเป็นยังไง เขาอาจคิดอะไร และต่อไปอาจทำอะไร'],
      [['对方当前状态', 'สถานะของอีกฝ่ายตอนนี้'], ['对方可能的想法', 'สิ่งที่อีกฝ่ายอาจคิด'], ['行动倾向', 'แนวโน้มการกระทำ']]],
    ['crush', ['暗恋牌阵', 'คนที่แอบชอบ'], ['看对方对你的印象、可能怎么想你，以及你可以试着做什么。', 'ดูว่าเขาประทับใจอะไรในตัวคุณ เขาอาจคิดยังไงกับคุณ และคุณลองทำอะไรได้บ้าง'],
      [['TA对你的印象', 'ความประทับใจที่มีต่อคุณ'], ['TA对你的想法', 'สิ่งที่เขาอาจคิดเกี่ยวกับคุณ'], ['指引牌', 'ไพ่แนะนำ']], 'dip'],
    ['love-triangle', ['爱情三角', 'สามมุมของความรัก'], ['看你现在的感受、对方的状态，以及你们接下来可能怎么相处。', 'ดูว่าตอนนี้คุณรู้สึกยังไง อีกฝ่ายเป็นยังไง และต่อไปคุณสองคนอาจเข้าหากันแบบไหน'],
      [['你的状态', 'สถานะของคุณ'], ['对方状态', 'สถานะของอีกฝ่าย'], ['发展趋势', 'แนวโน้มความสัมพันธ์']], 'dip'],
    ['reunion', ['复合评估', 'ประเมินการกลับมาคบกัน'], ['看当初为什么分开、现在各自过得怎样、还有什么没解决，以及有没有机会再联系。', 'ดูว่าทำไมถึงเลิกกัน ตอนนี้แต่ละคนเป็นยังไง ยังมีเรื่องไหนค้างอยู่ และมีโอกาสกลับมาคุยกันไหม'],
      [['分手原因', 'เหตุที่เลิกกัน'], ['双方现状', 'สถานะของทั้งสองฝ่าย'], ['复合障碍', 'อุปสรรคในการกลับมาคบ'], ['复合机会', 'โอกาสกลับมาคบ']], 'fan-cross'],
    ['breakup-choice', ['分手抉择', 'ตัดสินใจเรื่องการเลิกรา'], ['看让你想分开的原因、让你想留下的理由、分开后的变化，以及哪条路更适合你。', 'ดูเหตุที่อยากเลิก เหตุที่ยังอยากอยู่ต่อ อะไรอาจเปลี่ยนถ้าแยกกัน และทางไหนเหมาะกับคุณกว่า'],
      [['分手原因', 'เหตุที่คิดจะเลิก'], ['挽留价值', 'คุณค่าของการประคองความสัมพันธ์'], ['分手影响', 'ผลของการเลิกรา'], ['最佳选择', 'ทางเลือกที่เหมาะสม']], 'fan-cross'],
    ['crisis', ['危机处理', 'รับมือภาวะวิกฤต'], ['看眼前是什么问题、会带来什么影响、各方怎么想，以及可以先做哪一步。', 'ดูว่าปัญหาตรงหน้าคืออะไร อาจกระทบอะไรบ้าง แต่ละฝ่ายคิดยังไง และควรเริ่มทำอะไร'],
      [['问题本质', 'แก่นของปัญหา'], ['威胁程度', 'ระดับความเสี่ยง'], ['双方立场', 'จุดยืนของทั้งสองฝ่าย'], ['解决建议', 'แนวทางแก้ไข']], 'cross'],
    ['exam', ['考试牌阵', 'เรื่องการสอบ'], ['看你准备得怎样、哪里可能比较难，以及考试可能会有什么结果。', 'ดูว่าคุณพร้อมแค่ไหน ตรงไหนอาจยาก และผลสอบอาจออกมาแบบไหน'],
      [['准备程度', 'ระดับความพร้อม'], ['考试难度', 'ความยากของการสอบ'], ['可能结果', 'ผลที่เป็นไปได้']]],
    ['career', ['职业发展', 'เส้นทางอาชีพ'], ['看工作现状、手头的机会、可能遇到的难处，以及下一步可以往哪走。', 'ดูว่างานตอนนี้เป็นยังไง มีโอกาสอะไร อาจติดตรงไหน และก้าวต่อไปไปทางไหนดี'],
      [['当前状况', 'สถานการณ์ปัจจุบัน'], ['机遇', 'โอกาส'], ['挑战', 'ความท้าทาย'], ['发展方向', 'ทิศทางการเติบโต']]],
    ['lost-item', ['失物寻找', 'ตามหาของหาย'], ['回想东西最后出现时的情况，看看有什么线索、可以先去哪里找。', 'นึกถึงตอนที่เห็นของครั้งสุดท้าย ดูว่ามีเบาะแสอะไรและควรเริ่มหาที่ไหน'],
      [['物品状态', 'สภาพของสิ่งของ'], ['方位提示', 'เบาะแสเรื่องตำแหน่ง'], ['寻找建议', 'คำแนะนำในการค้นหา']], 'steps'],
    ['short-term', ['短期运势', 'แนวโน้มระยะสั้น'], ['看你这几天的状态、事情可能怎么变，以及现在可以先做什么。', 'ดูว่าช่วงนี้คุณเป็นยังไง อะไรอาจเปลี่ยน และตอนนี้เริ่มทำอะไรได้บ้าง'],
      [['近期状态', 'สถานะช่วงนี้'], ['发展方向', 'ทิศทางต่อจากนี้'], ['建议', 'คำแนะนำ']], 'dip'],
    ['relationship-assessment', ['关系评估', 'ประเมินความสัมพันธ์'], ['三张牌分别看你怎么想、对方是什么态度，以及你们接下来可能会怎么相处。', 'ไพ่สามใบจะดูว่าคุณคิดยังไง อีกฝ่ายมีท่าทียังไง และความสัมพันธ์อาจเป็นยังไงต่อ'],
      [['你的看法', 'มุมมองของคุณ'], ['对方态度', 'ท่าทีของอีกฝ่าย'], ['关系走向', 'แนวโน้มความสัมพันธ์']], 'dip'],
    ['conflict', ['化解矛盾', 'คลี่คลายความขัดแย้ง'], ['看分歧从哪来、对方可能怎么想、怎么开口比较好，以及谈过之后可能会怎样。', 'ดูว่าเริ่มไม่ลงรอยกันตรงไหน อีกฝ่ายอาจคิดอะไร ควรเริ่มคุยยังไง และหลังคุยแล้วอาจเป็นยังไงต่อ'],
      [['问题原因', 'สาเหตุของปัญหา'], ['对方心态', 'มุมคิดของอีกฝ่าย'], ['解决方法', 'วิธีคลี่คลาย'], ['发展趋势', 'แนวโน้มต่อจากนี้']], 'cross'],
    ['two-options', ['二选一', 'เปรียบเทียบสองทางเลือก'], ['先看你现在的情况，再按你提到的顺序看看每个选择可能带来什么。', 'ดูสถานการณ์ของคุณก่อน แล้วเทียบทีละทางตามลำดับที่คุณเล่าว่าแต่ละทางอาจพาไปเจออะไร'],
      [['现状分析', 'วิเคราะห์สถานการณ์ตอนนี้'], ['选择A结果', 'ผลของทางเลือก A'], ['选择B结果', 'ผลของทางเลือก B']], 'peak'],
  ].map(([id, name, description, positions, layout = 'row']) => ({
    id, name: localized(name), description: localized(description), count: positions.length,
    positions: positions.map(localized), layout, questionFirst: true,
  }));
  for (const spread of questionSpreads) spreads[spread.id] = spread;

  function localizeSpreadReferences(text, language) {
    return text.replace(/([a-z0-9_-]+)(\s*牌阵)?/gi, (reference, code, suffix) => {
      const id = code.toLowerCase();
      if (!Object.prototype.hasOwnProperty.call(spreads, id)) return reference;
      const name = spreads[id].name[language];
      return suffix && !name.endsWith('牌阵') ? name + suffix : name;
    });
  }

  // Match the question's intent before matching its subject or time frame.
  function validFocus(focus) {
    return !!focus && ['zh', 'th'].every(lang => typeof focus[lang] === 'string' &&
      focus[lang].trim() === focus[lang] && focus[lang].length >= 2 && focus[lang].length <= 32 &&
      !/[\x00\r\n<>]/u.test(focus[lang])) && /[\u3400-\u9fff]/u.test(focus.zh) && /[\u0e01-\u0e5b]/u.test(focus.th);
  }

  function validFocuses(focus) {
    return Array.isArray(focus) && focus.length === 3 && focus.every(validFocus) &&
      ['zh', 'th'].every(lang => new Set(focus.map(item => item[lang])).size === 3);
  }

  function cardPositions(report) {
    const spread = spreads[report?.spreadId] || spreads.relationship;
    const planned = report?.questionPlan?.positions;
    if (planned?.length === spread.count) return planned.map(position => position.name);
    const focus = report?.cards?.map(card => card.focus) || report?.focus;
    return spread.id === 'universal' && validFocuses(focus) ? focus : spread.positions;
  }

  function payloadCards(report) {
    const focus = report.cards.map(card => card.focus);
    if (report.spreadId === 'universal' && validFocuses(focus)) {
      return report.cards.map(({ id, reversed, focus }) => ({ id, reversed, focus }));
    }
    return report.cards.map(({ id, reversed }) => ({ id, reversed }));
  }
  function clarifyQuestion(question){
    // Only exact broad phrases need a follow-up; short but specific questions pass through.
    const normalized=String(question??'').trim().toLowerCase().replace(/[\s\p{P}]/gu,'');
    const matches=(zh,th)=>zh.includes(normalized)||th.some(value=>[value,value+'ค่ะ',value+'ครับ'].some(x=>x.replace(/[\s\p{P}]/gu,'')===normalized));
    const currentRelationship={label:{zh:'目前这段关系',th:'ความสัมพันธ์ตอนนี้'},question:{zh:'目前这段关系里，我最需要看清什么？',th:'ในความสัมพันธ์นี้ ฉันควรทำความเข้าใจเรื่องใดให้ชัดขึ้น?'}};
    const currentWork={label:{zh:'目前工作里的困惑',th:'เรื่องที่ติดใจในงาน'},question:{zh:'目前工作里的困惑，我可以怎样理清下一步？',th:'ฉันอยากเข้าใจปัญหาในงานให้ชัดขึ้น ควรเริ่มอย่างไร?'}};
    if(matches(['感情','爱情','想问感情','想咨询感情','感情问题'],['ความรัก','เรื่องความรัก','อยากถามเรื่องความรัก','ปรึกษาความรัก','ปัญหาความรัก','ความสัมพันธ์','เรื่องความสัมพันธ์']))return {
      id:'relationship',prompt:{zh:'关于感情，你更想聊哪一件事？',th:'เรื่องความรัก คุณอยากคุยเรื่องไหนมากที่สุด?'},
      options:[currentRelationship,
        {label:{zh:'准备新的相遇',th:'เปิดใจพบคนใหม่'},question:{zh:'我想准备好新的相遇，可以先做些什么？',th:'ฉันอยากเปิดใจพบคนใหม่ ควรเริ่มอย่างไร?'}},
        {label:{zh:'继续，还是放下',th:'ไปต่อหรือพอแค่นี้'},question:{zh:'这段关系，我该继续还是放下？',th:'ฉันควรไปต่อกับความสัมพันธ์นี้ หรือพอแค่นี้?'}}]
    };
    if(matches(['事业','工作','想问事业'],['งาน','การงาน','เรื่องงาน','อาชีพ','อยากถามเรื่องงาน','อยากปรึกษาเรื่องงาน','ปรึกษาเรื่องงาน']))return {
      id:'work',prompt:{zh:'关于工作，你更在意哪一个问题？',th:'เรื่องงาน ตอนนี้คุณอยากมองประเด็นไหนให้ชัด?'},
      options:[currentWork,{label:{zh:'是否换一份工作',th:'เปลี่ยนงานดีไหม'},question:{zh:'我该继续目前的工作，还是考虑换工作？',th:'ฉันควรลาออกไปหางานใหม่ หรืออยู่ที่งานเดิม?'}}]
    };
    if(matches(['运势','算一下','看看','帮我看看','不知道问什么','咨询'],['ดวง','ดูดวง','ดูให้หน่อย','ช่วยดูให้หน่อย','ไม่รู้จะถามอะไร','ปรึกษา','อยากปรึกษา']))return {
      id:'general',prompt:{zh:'可以从一件在意的事开始，你想先聊什么？',th:'เริ่มจากเรื่องที่คุณใส่ใจได้ อยากคุยเรื่องไหนก่อน?'},
      options:[{label:{zh:'关系里的心事',th:'เรื่องความสัมพันธ์'},question:{...currentRelationship.question}},
        {label:{zh:'准备新的感情',th:'เปิดใจให้ความรักครั้งใหม่'},question:{zh:'单身的我，怎样准备好一段新的感情？',th:'ฉันยังโสด จะเตรียมตัวเปิดใจให้ความรักครั้งใหม่อย่างไร?'}},
        {label:{zh:'复合，还是放下',th:'กลับไปคบหรือปล่อยมือ'},question:{zh:'这段感情，我该复合还是放下？',th:'ความรักครั้งเก่า ฉันควรกลับไปคบหรือไม่?'}}]
    };
    return null;
  }
  function randomInt(max){if(!Number.isInteger(max)||max<1)throw new Error('Invalid random range');const limit=Math.floor(4294967296/max)*max;let n;do{const v=new Uint32Array(1);crypto.getRandomValues(v);n=v[0]}while(n>=limit);return n%max}
  const initialVisitTotal=198806;
  function shuffle(){const a=Array.from({length:22},(_,id)=>({id,reversed:randomInt(2)===1}));for(let i=a.length-1;i>0;i--){const j=randomInt(i+1);[a[i],a[j]]=[a[j],a[i]]}return a}
  function deckFanRows(){
    let index=0;
    return [6,5,6,5].map(size=>Array.from({length:size},(_,offset)=>{
      const distance=offset-(size-1)/2;
      return {index:index++,angle:distance*6,drop:Math.round(distance*distance*1.8)};
    }));
  }
  function validCards(cards,n){return Array.isArray(cards)&&cards.length===n&&cards.every(c=>c&&typeof c==='object'&&Number.isInteger(c.id)&&c.id>=0&&c.id<22&&typeof c.reversed==='boolean')&&new Set(cards.map(c=>c.id)).size===n}
  function validReport(r){const spreadId=r?.spreadId===undefined?'relationship':r.spreadId;const spread=Object.prototype.hasOwnProperty.call(spreads,spreadId)?spreads[spreadId]:null;return !!r&&!!spread&&typeof r.id==='string'&&/^MIRA-[A-Z0-9-]+$/.test(r.id)&&typeof r.topic==='string'&&typeof r.question==='string'&&r.question.length<=180&&Number.isFinite(r.created)&&validCards(r.cards,spread.count)&&typeof r.unlocked==='boolean'}
  function makeReport(topic,question,cards,spreadId='relationship'){const spread=Object.prototype.hasOwnProperty.call(spreads,spreadId)?spreads[spreadId]:null;if(!spread)throw new Error('Unknown spread');if(!validCards(cards,spread.count))throw new Error('Select '+spread.count+' different cards');return {id:'MIRA-'+Date.now().toString(36).toUpperCase()+'-'+randomInt(1679616).toString(36).padStart(4,'0').toUpperCase(),topic,question:String(question||'').trim().slice(0,180),spreadId,cards:cards.map(c=>({...c})),created:Date.now(),unlocked:false,plan:[false,false,false],messages:[]}}
  async function readTarotEvents(response, onEvent) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const {value, done} = await reader.read();
        if (done) throw new Error('Tarot stream ended before the result');
        buffer += decoder.decode(value, {stream:true});
        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const frame = buffer.slice(0,boundary);
          buffer = buffer.slice(boundary+2);
          if (!frame.startsWith('data: ')) continue;
          const event = JSON.parse(frame.slice(6));
          if (event.type === 'result') return event;
          if (event.type === 'error') throw new Error(typeof event.code === 'string' ? event.code : 'upstream_unavailable');
          onEvent(event);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }
  root.TarotCore={readTarotEvents,randomInt,shuffle,deckFanRows,validCards,validReport,makeReport,spreads,questionSpreads,localizeSpreadReferences,clarifyQuestion,cardPositions,validFocuses,payloadCards,initialVisitTotal};
})(typeof window==='undefined'?globalThis:window);
