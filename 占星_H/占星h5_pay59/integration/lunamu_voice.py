"""Reader-facing ZX copy. Planet names, placements, dates and orbs come from the saved chart."""
from datetime import date, datetime
import json
import re
from zoneinfo import ZoneInfo

from .bazi_reports import InvalidBaziReport, language_matches
from .lunamu import COLORS, ELEMENTS, GOALS, GOAL_ACTIONS, LENSES, RELATIONSHIPS, reading_element


VOICE_REVISION = 6
HIGHLIGHT_REVISION = 2
# Each pair is authored for its own language. The order follows the tropical zodiac.
PORTRAITS = (
    (("人群还在等的时候，你已经试了第一步", "一件事悬在那里，最让你坐不住的往往是大家都等别人先动。你愿意先试一次，给后来的人一个可以接手的开头。"),
     ("ระหว่างที่คนอื่นยังรอ คุณมักเป็นคนลองก่อน", "เวลาทั้งวงมองหน้ากัน คุณอาจเป็นคนแรกที่ลุกขึ้นลอง พอมีใครเริ่มสักก้าว คนที่เหลือก็เห็นว่าตัวเองจะช่วยตรงไหน")),
    (("你记得什么经得起第二次、第三次", "热闹散去后，你还会回来看看东西好不好用、承诺有没有兑现。一段关系或一门手艺，也是这样一点点赢得你的信任。"),
     ("คุณจำได้ว่าอะไรยังดีอยู่เมื่อกลับไปหามันอีกครั้ง", "พอความตื่นเต้นจางลง คุณมักกลับไปดูว่าของชิ้นนั้นยังใช้ดีไหม คนคนนั้นยังทำตามที่พูดหรือเปล่า ความไว้ใจของคุณค่อย ๆ โตจากรายละเอียดเหล่านี้")),
    (("你总能听见一句话里没被问出来的问题", "别人聊完一件事，你可能还惦记其中一个用词。顺着它再问一句，两件原本各说各的事，忽然就接上了。"),
     ("คุณได้ยินคำถามที่ยังไม่มีใครถาม", "บางครั้งวงสนทนาจบไปแล้ว แต่คำหนึ่งยังติดอยู่ในใจคุณ พอหยิบคำนั้นกลับมาถาม เรื่องสองเรื่องที่ดูไกลกันก็เริ่มเชื่อมถึงกัน")),
    (("你记住的，常常是别人随口说的小事", "有人一句带过怕冷，下次见面你会想起给他留个背风的位置。你表达在意的方式，往往藏在这些能让人舒服一点的安排里。"),
     ("คุณเก็บเรื่องที่คนอื่นพูดผ่าน ๆ ไว้ในใจ", "ใครสักคนอาจเคยบอกว่าหนาวง่าย พอเจอกันอีกทีคุณก็จำได้และเว้นที่นั่งหลบลมไว้ให้ ความใส่ใจของคุณมักอยู่ในรายละเอียดแบบนี้")),
    (("一件事到了你手上，往往就有了观众", "你讲起真正喜欢的东西时，旁边的人会想抬头看一眼。那份感染力也能用来替一个还没敢开口的人留住大家的注意。"),
     ("เรื่องที่คุณรักมักทำให้คนรอบตัวเงยหน้าขึ้นฟัง", "เมื่อได้เล่าถึงสิ่งที่ชอบ คุณทำให้คนอื่นอยากเห็นมันด้วยตาตัวเอง ความสามารถเดียวกันนี้ใช้เปิดพื้นที่ให้คนที่ยังไม่กล้าพูดได้ด้วย")),
    (("别人说差不多了，你看见最后那一处", "一个顺序、一处措辞、一个让人反复出错的细节，都可能让你停下来。经过你的手，后来的人往往能少走一步弯路。"),
     ("ตรงที่คนอื่นพอใจแล้ว คุณยังเห็นจุดเล็ก ๆ อีกจุด", "คุณอาจสะดุดกับลำดับขั้น คำคำหนึ่ง หรือรายละเอียดที่ทำให้คนทำพลาดซ้ำ พอคุณแก้ตรงนั้น คนที่มาต่อก็ทำงานได้ง่ายขึ้น")),
    (("你听得见一张桌子上，谁还没说完", "两个人各执一词时，你往往能听出他们各自在护着什么。你替人找到坐下来谈的余地，也值得给自己的意见留一把椅子。"),
     ("คุณสังเกตได้ว่าใครยังพูดไม่จบ", "เวลาสองคนเห็นต่าง คุณมักจับได้ว่าแต่ละฝ่ายกำลังห่วงอะไร พอคุณช่วยให้ทั้งคู่คุยกันต่อได้ ลองเผื่อที่ให้ความเห็นของตัวเองในวงนั้นด้วย")),
    (("一句轻描淡写的话，你愿意听到深处", "有些人说到要紧处会突然带过去。你容易记住那次停顿，也有耐心等到对方愿意把后半句说完。"),
     ("คุณมีเวลาฟังสิ่งที่ซ่อนอยู่หลังคำสั้น ๆ", "บางคนพูดข้ามเรื่องสำคัญไปเร็วเป็นพิเศษ คุณอาจจำจังหวะที่เขาหยุดได้ และรอจนเขาพร้อมกลับมาเล่าส่วนที่ค้างอยู่")),
    (("你喜欢把听来的答案，带到真实的地方试一试", "一张旧地图或一门没学过的课，都可能勾起同一个念头，亲自去看会是什么样。你最生动的见解常常从这样的尝试里长出来。"),
     ("คุณอยากพาคำตอบที่ได้ยินไปลองด้วยตัวเอง", "แผนที่เก่าสักแผ่นหรือวิชาที่ไม่เคยเรียนอาจทำให้คุณอยากออกไปดู ความคิดที่คุณเล่าได้เต็มปากมักมาจากสิ่งที่เคยลองด้วยตัวเอง")),
    (("你会替一个遥远的愿望，腾出下周的时间", "别人听到的是长远打算，你已经在想先腾哪半天、谁能接手哪一步。越看重的事，你越愿意把它安放进普通日子里。"),
     ("คุณหาที่ให้ความฝันไกล ๆ ในตารางสัปดาห์หน้าได้", "เวลาคนอื่นได้ยินแผนระยะยาว คุณอาจกำลังคิดว่าต้องกันครึ่งวันไหนไว้ หรือใครจะช่วยขั้นแรก ยิ่งเรื่องนั้นสำคัญ คุณยิ่งอยากให้มันมีที่อยู่ในชีวิตประจำวัน")),
    (("你会问，为什么大家一直用这一种办法", "一个沿用多年的规矩也许已经让好几个人费力，却没人停下来问。你擅长从旁边看一眼，替整桌人提出另一个可能。"),
     ("คุณกล้าถามว่าทำไมเราถึงทำแบบเดิมมาตลอด", "กติกาที่ใช้มานานอาจทำให้หลายคนเหนื่อยโดยไม่มีใครทันถาม คุณมักมองจากอีกมุมและเสนอวิธีที่ทั้งวงยังไม่เคยลอง")),
    (("你先听出语气，才听清那句话", "一句普通的问候，有时会因为声音轻了一点而让你停步。你对这种细微变化的敏感，也能帮你找到一句真正合时宜的回应。"),
     ("คุณได้ยินน้ำเสียงก่อนจะทันคิดถึงถ้อยคำ", "คำทักทายธรรมดาอาจทำให้คุณหยุดฟังเพราะเสียงเบากว่าทุกที ความไวต่อรายละเอียดแบบนี้ช่วยให้คุณหาคำตอบที่พอดีกับช่วงเวลานั้นได้")),
)

# A placement changes how the reader's chosen theme is expressed, even with the same answers.
SIGN_RHYTHMS = (
    ("你往往要亲手试过，才知道自己究竟愿意走多远。", "คุณมักต้องลองด้วยตัวเองสักครั้ง จึงจะรู้ว่าอยากไปต่อไกลแค่ไหน"),
    ("一个约定能不能在普通日子里兑现，容易成为你心里的分量。", "เรื่องที่มีน้ำหนักสำหรับคุณมักเป็นข้อตกลงที่ทำได้จริงแม้ในวันธรรมดา"),
    ("有些答案，是你跟一个会追问的人聊着聊着才想明白的。", "บางคำตอบของคุณเพิ่งชัดขึ้นตอนที่มีคนตั้งใจฟังและถามต่ออีกสักคำ"),
    ("一句让你放松下来的回应，可能比当场做出决定更重要。", "บางครั้งคำตอบที่ทำให้คุณสบายใจพอจะเล่าต่อมีความหมายกว่าการรีบตัดสินใจ"),
)
TALENTS = {
    "earth": (("你能把一句承诺，变成看得见的安排", "你可以留意自己什么时候会主动补上那个细节。有人提出想法，你已经看见它需要多少时间、谁还在等一个答复。"),
              ("คุณทำให้คำรับปากกลายเป็นสิ่งที่จับต้องได้", "ลองนึกถึงครั้งที่ใครเสนอไอเดียแล้วคุณเห็นทันทีว่าต้องเผื่อเวลาเท่าไร หรือใครยังรอคำตอบ รายละเอียดตรงนั้นทำให้เรื่องเดินต่อได้")),
    "water": (("你能听见谈话里那一下短短的停顿", "下次有人说“都可以”，也许你会想再等半拍。给对方把后半句说完的机会，是你可以主动运用的本事。"),
              ("คุณได้ยินจังหวะเงียบสั้น ๆ ในบทสนทนา", "ครั้งหน้าที่ใครบอกว่า “อะไรก็ได้” ลองรออีกนิด การเว้นที่ให้เขาพูดต่อจนจบอาจเป็นความสามารถที่คุณใช้ได้ตั้งใจขึ้น")),
    "fire": (("你敢让一个想法先有第一版", "一桌人还在讨论可不可行时，你很适合拿起纸画出第一版。别人有东西可以指给你看，谈话就有了进展。"),
             ("คุณกล้าทำฉบับแรกให้คนอื่นเห็น", "ระหว่างที่ทุกคนกำลังหารือว่าไอเดียนี้เป็นไปได้ไหม คุณอาจหยิบกระดาษมาร่างให้ดู พอมีของจริงให้ชี้ บทสนทนาก็ขยับไปได้อีกก้าว")),
    "air": (("你换一个问法，别人就有了开口的余地", "一场讨论绕回原地时，你可以问“我们究竟想替谁解决这件事？”你擅长的那一步，可能正是把大家带回同一个问题。"),
            ("พอคุณเปลี่ยนคำถาม คนอื่นก็มีที่ให้พูดต่อ", "เมื่อวงสนทนาเริ่มวน ลองถามว่าเรากำลังช่วยใครแก้เรื่องอะไร การพาทุกคนกลับมาเห็นคำถามเดียวกันอาจเป็นจุดที่คุณถนัด")),
}
RELATIONSHIP_STORIES = {
    "partnered": (("在亲近的人面前，你也值得被问一句", "恋爱里，你可能已经很会听出对方累不累。下次安排两个人的周末，也给自己的偏好留一个位置。"),
                  ("ในความสัมพันธ์ คุณก็ควรมีคนถามความต้องการบ้าง", "ตอนคบกัน คุณอาจฟังออกว่าอีกฝ่ายเหนื่อยตั้งแต่เขายังพูดไม่จบ ครั้งหน้าที่วางแผนวันหยุด ลองใส่สิ่งที่คุณอยากทำลงไปด้วย")),
    "recentlySeparated": (("分开以后，你可以慢慢认回自己的日常", "刚分手时，最空的也许是惯常发消息的那个时刻。先把那十分钟留给自己，想想以前一个人也喜欢怎么过。"),
                          ("หลังเลิกรา คุณค่อย ๆ ทวงช่วงเวลาเล็ก ๆ ของตัวเองคืนได้", "สิ่งที่รู้สึกว่างที่สุดอาจเป็นช่วงที่เคยส่งข้อความหากัน ลองเก็บสิบนาทีนั้นไว้ให้ตัวเอง แล้วนึกว่าเมื่อก่อนคุณชอบใช้มันอย่างไร")),
    "engaged": (("答应一起走以后，还有些小事值得慢慢谈", "订下婚约，亲友常会先问日期。只属于你们两个人的问题更日常，譬如忙了一天回到家，各自希望被怎样迎接。"),
                ("หลังตอบตกลงกันแล้ว ยังมีเรื่องเล็ก ๆ ที่น่าคุย", "พอหมั้นกัน คนรอบตัวมักถามถึงวันแต่ง เรื่องที่มีแค่คุณสองคนตอบได้กลับอยู่ในวันธรรมดา เช่น กลับบ้านหลังวันที่เหนื่อยแล้วอยากให้อีกคนต้อนรับอย่างไร")),
    "married": (("越熟悉的人，越值得听到你把话说完整", "婚后的默契会替你们省下许多解释，也可能让一句“我来吧”变成理所当然。挑一件最近频繁落在你身上的小事，把它拿回桌面谈。"),
                ("ยิ่งคุ้นกัน ยิ่งควรได้ยินสิ่งที่คุณอยากพูดจนจบ", "ความคุ้นเคยในชีวิตแต่งงานช่วยให้เข้าใจกันเร็ว และอาจทำให้คำว่าเดี๋ยวทำเองกลายเป็นหน้าที่ประจำ ลองหยิบงานเล็ก ๆ ที่ตกอยู่กับคุณบ่อยขึ้นมาคุยกัน")),
    "seeking": (("你期待的亲密，可以从一次聊得自在开始", "寻找灵魂伴侣时，一个值得记住的细节是，你说出不同意见以后，对方还愿不愿意好奇地听下去。下次见面，给一个真正在意的话题留点时间。"),
                ("ความใกล้ชิดที่คุณกำลังมองหาอาจเริ่มจากการคุยอย่างสบายใจ", "ระหว่างมองหาคู่ใจ ลองสังเกตตอนที่คุณเห็นต่างแล้วอีกฝ่ายยังอยากฟังต่อไหม ครั้งหน้าที่พบกัน ลองเผื่อเวลาให้เรื่องหนึ่งที่คุณสนใจจริง ๆ")),
    "single": (("你一个人的日子里，也有值得守住的安排", "单身时，你可以发现自己喜欢怎样吃一顿饭、过一个周末。记住其中一件，将来邀请别人走近时，你也说得清想和对方分享什么。"),
               ("ในวันที่อยู่คนเดียว คุณมีจังหวะบางอย่างที่อยากเก็บไว้", "ช่วงที่โสดทำให้คุณสังเกตได้ว่าชอบกินข้าวหรือใช้วันหยุดแบบไหน ลองจำไว้สักอย่าง วันหนึ่งเมื่ออยากชวนใครเข้ามา คุณจะบอกได้ว่าอยากแบ่งปันอะไร")),
    "complicated": (("关系还没说清时，你可以先把自己的期待说清", "一条时近时远的消息，很容易让你花整晚猜它的意思。下一次对话里，选一句你想亲耳听到回答的问题，给自己一个能往下走的依据。"),
                    ("เมื่อความสัมพันธ์ยังค้างคา คุณบอกความต้องการของตัวเองให้ชัดได้", "ข้อความที่บางทีก็ดูใกล้ชิด บางทีก็ดูห่าง อาจทำให้คุณใช้ทั้งคืนตีความ ครั้งหน้าลองเลือกสักเรื่องที่อยากฟังคำตอบจากปากอีกฝ่ายจริง ๆ")),
}

GOAL_STORIES = {
    "family": ("你想让家里更和睦。有时最值得留意的，是一家人都有空，却各自在等谁先坐下来。", "คุณอยากให้บ้านอบอุ่นขึ้น บางครั้งสิ่งที่น่าสังเกตคือช่วงที่ทุกคนมีเวลาแต่ยังรอให้ใครสักคนชวนมานั่งด้วยกัน"),
    "career": ("你想让事业更进一步。有些你已经做得很好的事，只留下了一句“处理好了”。值得让别人知道，你当时究竟解决了什么。", "คุณอยากเติบโตในงาน หลายเรื่องที่คุณจัดการได้ดีอาจเหลือเพียงประโยคว่าเรียบร้อยแล้ว ลองให้คนอื่นได้เห็นบ้างว่าตรงนั้นคุณแก้ปัญหาอะไรไป"),
    "health": ("你把身体健康列进了目标。日程总会被打乱，值得找到一件忙起来也还愿意为自己保留的小事。", "คุณให้ความสำคัญกับสุขภาพ ตารางชีวิตเปลี่ยนได้เสมอ สิ่งที่น่าค้นหาคือเรื่องเล็กพอที่คุณยังอยากทำเพื่อตัวเองแม้ในวันที่ยุ่ง"),
    "marriage": ("你期待步入婚姻。想象一下婚礼过后一个普通的星期二，你最希望有人和你一起分担哪件事？这个答案比一份筹备清单更贴近你的期待。", "คุณอยากแต่งงาน ลองนึกถึงวันอังคารธรรมดาหลังงานแต่ง คุณอยากมีใครช่วยแบ่งเบาเรื่องไหนเป็นพิเศษ คำตอบนั้นบอกได้มากว่าชีวิตคู่แบบใดมีความหมายกับคุณ"),
    "travel": ("你想去更远的地方。回想一趟至今还记得的出行，留在脑海里的究竟是一段路、一次交谈，还是某个可以自由安排的下午？", "คุณอยากออกเดินทางไกล ลองนึกถึงทริปที่ยังจำได้ดี สิ่งที่อยู่ในใจคือถนนสายหนึ่ง คนที่ได้คุยด้วย หรือบ่ายวันที่คุณเลือกเองว่าจะไปไหน"),
    "education": ("你想继续深造。想象一下学完之后，第一次有人把那件事交给你做。你希望自己能独立完成哪一步？那个细节可以帮你挑课程。", "คุณอยากเรียนต่อ ลองนึกถึงครั้งแรกหลังเรียนจบที่มีคนฝากงานนั้นให้ทำ คุณอยากทำขั้นตอนไหนได้ด้วยตัวเอง คำตอบนี้ช่วยให้เลือกวิชาได้ตรงใจขึ้น"),
    "friends": ("你想结交新朋友。最容易延续的关系，有时就从散场后两个人都还想聊的那句话开始。", "คุณอยากรู้จักเพื่อนใหม่ บางครั้งมิตรภาพที่ไปต่อได้เริ่มจากเรื่องเดียวที่ทั้งคู่ยังอยากคุย แม้งานจะเลิกแล้ว"),
    "children": ("养育孩子是你在意的未来。可以先想一个很小的画面，当孩子把一件刚发现的东西拿给你看，你希望自己有怎样的时间和心情接住它？", "การเลี้ยงลูกอยู่ในภาพอนาคตของคุณ ลองนึกถึงตอนที่เด็กคนหนึ่งเอาสิ่งที่เพิ่งค้นพบมาให้ดู คุณอยากมีเวลาและสภาพใจแบบไหนเพื่อรับฟังเขา"),
}
COLOR_CUES = {
    "red": ("把你选的红色留给今天就能动手的那一步。", "ใช้สีแดงที่คุณเลือกขีดไว้ตรงก้าวที่ลงมือทำได้วันนี้"),
    "yellow": ("用你喜欢的黄色在日历上圈出一小段真正空着的时间。", "ใช้สีเหลืองที่คุณชอบวงช่วงสั้น ๆ ที่ยังว่างจริงในปฏิทิน"),
    "blue": ("找张蓝色便签，先写下你愿意花心思的一件事。", "หยิบกระดาษโน้ตสีน้ำเงินมาเขียนเรื่องหนึ่งที่คุณเต็มใจให้เวลากับมัน"),
    "orange": ("用你选的橙色标出可以先试做一版的地方。", "ใช้สีส้มที่คุณเลือกทำเครื่องหมายตรงส่วนที่ลองทำฉบับแรกได้"),
    "green": ("在日历上留一个绿色的小记号，一周后回来看看。", "แต้มสีเขียวไว้ในปฏิทินสักจุด แล้วกลับมาดูอีกครั้งในอีกหนึ่งสัปดาห์"),
    "violet": ("在一张紫色便签上留一句只有你自己看得懂的提醒。", "เขียนคำเตือนใจสั้น ๆ ที่มีความหมายกับคุณบนกระดาษสีม่วง"),
}
SHARED_ACTIONS = {
    ("career", "family"): (
        ("在最忙的那天，先替彼此留出半小时", "跟家人各挑一个这周最忙的时段，提前约定那天谁来接手一件小事。"),
        ("กันเวลาครึ่งชั่วโมงให้กันในวันที่ยุ่งที่สุด", "ลองเทียบตารางกับคนในบ้าน เลือกช่วงที่แต่ละคนยุ่งที่สุดในสัปดาห์นี้แล้วตกลงกันว่าใครจะช่วยรับเรื่องเล็ก ๆ เรื่องไหน"),
    ),
    ("career", "education"): (
        ("带着工作里那个老问题，去听一堂课", "挑一件工作中反复卡住的小事，带着它去试听一节课。下班前试一次刚学到的方法，看看省下了哪一步。"),
        ("พาโจทย์ที่ค้างอยู่ในงานไปลองเรียนหนึ่งคาบ", "หยิบปัญหาเล็ก ๆ ที่ติดซ้ำในงานไปเป็นโจทย์ตอนทดลองเรียนหนึ่งคาบ แล้วลองวิธีที่เพิ่งเรียนก่อนเลิกงาน ดูว่าขั้นตอนไหนง่ายขึ้น"),
    ),
    ("career", "health"): (
        ("给今天的工作定一个可以收工的时刻", "为今天的工作写下一条明确的收尾标准。做到它就收工，把省下来的一小段时间留给身体。"),
        ("เลือกเวลาที่คุณจะปิดงานและได้พักจริง ๆ", "เขียนไว้หนึ่งข้อว่างานวันนี้เสร็จถึงตรงไหนจึงพอ เมื่อถึงจุดนั้นให้ปิดงานและเก็บเวลาที่เหลือไว้พัก"),
    ),
    ("education", "friends"): (
        ("下次上完课，多留五分钟认识一个人", "找一堂允许初学者参加的小课。下课后，问身边的人下次想练什么，一次学习就有了认识新朋友的机会。"),
        ("หลังเลิกเรียนครั้งหน้า อยู่ต่ออีกห้านาทีเพื่อทำความรู้จักใครสักคน", "ลองไปเรียนคลาสสั้น ๆ ที่เปิดรับมือใหม่ หลังเลิกเรียนถามคนข้าง ๆ ว่าครั้งหน้าอยากฝึกอะไร การเรียนหนึ่งครั้งก็เปิดโอกาสให้รู้จักเพื่อนใหม่"),
    ),
    ("education", "travel"): (
        ("出发之前，先读十页那座城市的故事", "翻开你想去的城市地图，选一个真想弄懂的问题。借一本当地作者的书读十页，给这趟路添一个自己的理由。"),
        ("ก่อนออกเดินทาง ลองอ่านเรื่องของเมืองนั้นสักสิบหน้า", "เปิดแผนที่เมืองที่อยากไปแล้วเลือกสิ่งที่สงสัยจริง ๆ สักข้อ ลองอ่านงานของนักเขียนท้องถิ่นสิบหน้า ให้การเดินทางมีเหตุผลที่เป็นของคุณเอง"),
    ),
    ("friends", "travel"): (
        ("约一个同好，去走一条陌生的路", "选一条你愿意慢慢走的路线，约一位有共同兴趣的人一起踩点。路上各介绍一个自己发现的小地方。"),
        ("ชวนคนที่ชอบอะไรคล้ายกันไปเดินเส้นทางใหม่", "เลือกเส้นทางที่อยากค่อย ๆ เดิน แล้วชวนคนที่สนใจคล้ายกันไปสำรวจ ระหว่างทางผลัดกันแนะนำจุดเล็ก ๆ คนละแห่ง"),
    ),
    ("children", "family"): (
        ("问问家里人，那个习惯是怎样传下来的", "想想小时候哪件家庭小习惯至今还让你觉得温暖。问问家里人是怎样开始的，记下一样你想传下去的东西。"),
        ("ลองถามคนในบ้านว่าธรรมเนียมนั้นส่งต่อกันมาอย่างไร", "นึกถึงธรรมเนียมเล็ก ๆ ในบ้านตอนเด็กที่ยังทำให้อุ่นใจ ลองถามคนในครอบครัวว่ามันเริ่มขึ้นอย่างไร แล้วจดสิ่งหนึ่งที่อยากส่งต่อ"),
    ),
    ("children", "marriage"): (
        ("把你向往的家，写成餐桌上的一件小事", "写下你希望孩子从大人身上看到的一种相处方式，再为它举一个晚饭桌上就能发生的小例子。"),
        ("ลองนึกภาพบ้านที่คุณหวังไว้ผ่านเรื่องเล็ก ๆ ที่โต๊ะอาหาร", "เขียนวิธีปฏิบัติต่อกันสักอย่างที่คุณอยากให้เด็กเห็นจากผู้ใหญ่ แล้วนึกถึงตัวอย่างเล็ก ๆ ที่ทำได้จริงระหว่างกินข้าวเย็น"),
    ),
}
PERSONAL = {"sun", "moon", "mercury", "venus", "mars"}
MAJOR = PERSONAL | {"jupiter", "saturn", "uranus", "neptune", "pluto"}
THAI_MONTHS = ("มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน", "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม")
SIGN_CHARACTER = (
    ("果敢直接、富有开创性", "กล้าตัดสินใจและชอบริเริ่ม"),
    ("沉稳踏实、很有定力", "สุขุม หนักแน่น และมั่นคง"),
    ("好奇敏锐、思维灵活", "ช่างสงสัยและมีความคิดยืดหยุ่น"),
    ("细腻温和、重视情感联结", "อ่อนโยนและให้ความสำคัญกับความผูกพัน"),
    ("热情坦率、富有感染力", "อบอุ่น เปิดเผย และมีเสน่ห์"),
    ("细致严谨、重视条理", "ละเอียดรอบคอบและเป็นระเบียบ"),
    ("温和公允、讲究分寸", "อ่อนโยนและมีความเป็นธรรม"),
    ("沉静专注、洞察力敏锐", "ลุ่มลึกและมีสมาธิแน่วแน่"),
    ("坦率开阔、富有探索欲", "ตรงไปตรงมาและเปิดกว้างต่อสิ่งใหม่"),
    ("坚韧务实、沉着自持", "หนักแน่น จริงจัง และอยู่กับความเป็นจริง"),
    ("独立开明、富有创见", "เป็นตัวของตัวเองและมีความคิดริเริ่ม"),
    ("感受细腻、富有想象力", "ละเอียดอ่อนและมีจินตนาการ"),
)
# Short verb phrases describe the two placements together in the birth-sky opening.
SIGN_INSTINCTS = (
    ("在众人犹豫时迈出第一步", "กล้าเริ่มก่อนเมื่อคนอื่นยังลังเล"),
    ("耐心把想法做成看得见的东西", "ค่อย ๆ ทำให้สิ่งที่คิดกลายเป็นรูปเป็นร่าง"),
    ("从一句闲聊里听出新的可能", "มองเห็นความเป็นไปได้ใหม่จากบทสนทนาธรรมดา"),
    ("察觉身边人没说出口的需要", "รับรู้ความต้องการที่คนใกล้ตัวไม่ได้เอ่ยปาก"),
    ("把自己的热情传给在场的人", "ส่งต่อความกระตือรือร้นให้คนรอบข้าง"),
    ("留意别人一眼带过的细节", "สังเกตรายละเอียดที่คนอื่นมองผ่าน"),
    ("听懂意见相左的两个人各自在意什么", "เข้าใจว่าสองฝ่ายที่เห็นต่างต่างให้ความสำคัญกับอะไร"),
    ("循着一个细节追到事情的根源", "ตามรอยรายละเอียดเล็ก ๆ จนพบต้นตอของเรื่อง"),
    ("走出熟悉的圈子寻找答案", "ออกไปหาคำตอบนอกวงที่คุ้นเคย"),
    ("把长远的打算落实到眼前的一步", "เปลี่ยนแผนระยะยาวให้เป็นก้าวที่ลงมือทำได้วันนี้"),
    ("给习以为常的事找出另一种做法", "หาวิธีใหม่ให้กับสิ่งที่ผู้คนทำกันจนเคยชิน"),
    ("捕捉气氛里那些微妙的变化", "รับรู้ความเปลี่ยนแปลงเล็กน้อยในบรรยากาศ"),
)
DAYPARTS = ((5, "凌晨", "ช่วงก่อนรุ่งสาง"), (8, "清晨", "ช่วงเช้าตรู่"), (11, "上午", "ช่วงสาย"),
            (13, "中午", "ช่วงเที่ยง"), (17, "午后", "ช่วงบ่าย"), (19, "傍晚", "ช่วงเย็น"),
            (22, "夜晚", "ช่วงค่ำ"), (24, "深夜", "ช่วงดึก"))
# Zodiac order begins with Aries, Taurus, Gemini and Cancer, then the elements repeat.
ZODIAC_ELEMENT_TONES = (
    ("火象的热烈", "ความร้อนแรงของธาตุไฟ"), ("土象的沉稳", "ความหนักแน่นของธาตุดิน"),
    ("风象的轻盈", "ความพลิ้วไหวของธาตุลม"), ("水象的细腻", "ความละเอียดอ่อนของธาตุน้ำ"),
)
MOTIVES = {
    "sun": ("自己拿主意", "เป็นคนตัดสินใจเอง"), "moon": ("先安顿好感受", "ดูแลความรู้สึกให้เข้าที่"),
    "mercury": ("把想法说清楚", "อธิบายความคิดให้ชัด"), "venus": ("让彼此都感到被珍惜", "ทำให้ทั้งคู่รู้สึกว่ามีคุณค่า"),
    "mars": ("马上做点什么", "ลงมือทำทันที"), "jupiter": ("给新可能留个机会", "ให้โอกาสกับทางเลือกใหม่"),
    "saturn": ("先弄清自己能承担多少", "ดูให้ชัดว่ารับผิดชอบได้แค่ไหน"), "uranus": ("试试自己的做法", "ลองทำในแบบของตัวเอง"),
    "neptune": ("让想象多走一段", "ปล่อยให้จินตนาการไปต่อ"), "pluto": ("把事情问到底", "ตามเรื่องให้ถึงต้นตอ"),
}


def chosen_aspect(aspects, types, anchors):
    matches = []
    for pair in aspects:
        names = {pair["planet1"], pair["planet2"]}
        if pair["type"] in types and names <= MAJOR and names & PERSONAL and names & anchors:
            matches.append(pair)
    return min(matches, key=lambda p: p["orb"], default=None)


def thai_planet(point):
    return {"moon": "ดวงจันทร์", "sun": "ดวงอาทิตย์"}.get(point["id"], "ดาว" + point["label"].removeprefix("ดาว"))


def preference_planets(element, color):
    planets = [ELEMENTS[element][2]]
    if color:
        planets.append(COLORS[color][2])
    return planets


def chart_features(answers, points, group, aspects, aspect_names, language):
    """Choose two distinct, verifiable chart subjects. Preferences select the lens privately."""
    zh = language == "zh"
    goals = [GOALS[key][2] for key in answers["goals"]]
    anchors = preference_planets(reading_element(answers, points["sun"]), answers.get("color"))
    focus = next((planet for planet in goals if planet in anchors), goals[0])
    preferred = (focus, *anchors, RELATIONSHIPS[answers["relationship"]][2], *LENSES[answers["gender"]], *goals)
    features = []
    if len(group) >= 3 and any(p["id"] in PERSONAL for p in group):
        sign = group[0]["sign_name"]
        features.append({"kind": "cluster", "subject": f"{sign}的群星能量" if zh else f"กลุ่มดาวเคราะห์ในราศี{sign}"})
    pair = chosen_aspect(aspects, aspect_names, set(preferred))
    if pair and pair["orb"] <= 2:
        a, b = points[pair["planet1"]], points[pair["planet2"]]
        name = aspect_names[pair["type"]]
        subject = (f"{a['label']}与{b['label']}的{name}" if zh else f"มุม{name}ระหว่าง{thai_planet(a)}กับ{thai_planet(b)}")
        features.append({"kind": "aspect", "subject": subject})
    for key in dict.fromkeys((*preferred, "mercury", "venus", "sun", "mars")):
        if len(features) == 2:
            break
        if p := points.get(key):
            subject = f"{p['sign_name']}的{p['label']}" if zh else f"{thai_planet(p)}ในราศี{p['sign_name']}"
            features.append({"kind": "placement", "subject": subject})
    return features


def opening_place(birthplace, language):
    path = [p.strip() for p in (birthplace or "").split(" · ") if p.strip()]
    place = path[-1] if path else ""
    if language == "zh" and len(path) >= 2 and place.endswith(("区", "县", "旗")) and path[-2].endswith(("市", "州", "盟")):
        place = path[-2].removesuffix("市") + place
    return place


def birth_opening(profile, points, group, language, estimated, *, preview_feature=None):
    zh = language == "zh"
    column = 0 if zh else 1
    day = date.fromisoformat(profile["birth_date"])
    place = opening_place(profile.get("birthplace"), language)
    clock = profile.get("birth_time")
    part = next(p[column + 1] for p in DAYPARTS if int(clock[:2]) < p[0]) if clock else ""
    cluster = len(group) >= 3 and any(p["id"] in PERSONAL for p in group)
    sun = points["sun"]
    primary = group[0] if cluster else sun
    if preview_feature:
        subject = preview_feature["subject"]
        quality = SIGN_CHARACTER[primary["sign_index"]][column]
        other = points.get("moon") or points.get("mercury")
        sun_tone = ZODIAC_ELEMENT_TONES[sun["sign_index"] % 4][column]
        other_tone = ZODIAC_ELEMENT_TONES[other["sign_index"] % 4][column] if other else ""
        if zh:
            when = f"{day.year}年{day.month}月{day.day}日"
            if clock:
                hour, minute = map(int, clock.split(":"))
                when += f"{part}{hour - 12 if hour > 12 else hour}点{minute:02d}分"
            where = f"在{place}的天空下" if place else ""
            scene = f"{when}，你{where}与这个世界初次相遇。"
            sky = f"太阳落在{sun['sign_name']}"
            if other:
                sky = (f"太阳与{other['label']}同在{sun['sign_name']}" if other["sign_index"] == sun["sign_index"]
                       else f"{sky}，{other['label']}位于{other['sign_name']}")
                sky += (f"，两个落点都带着{sun_tone}" if other_tone == sun_tone
                        else f"，{sun_tone}与{other_tone}在你的星盘里交织")
            emphasis = {"cluster": "集中", "aspect": "紧密", "placement": "醒目"}[preview_feature["kind"]]
            basis = "按当天的星历估算，" if estimated else "那一刻，"
            return f"{scene}{basis}{sky}。其中，{subject}尤其{emphasis}。这份星盘展现出你{quality}的性格。"
        stamp = f"วันที่ {day.day} {THAI_MONTHS[day.month - 1]} พ.ศ. {day.year + 543}"
        when = f"{part}ของ{stamp} เวลา {clock} น." if clock else stamp
        where = f"ที่{place}" if place else ""
        scene = f"{when} คุณลืมตาดูโลก{where}"
        sky = f"ดวงอาทิตย์อยู่ในราศี{sun['sign_name']}"
        if other:
            sky = (f"ดวงอาทิตย์และ{thai_planet(other)}อยู่ในราศี{sun['sign_name']}เหมือนกัน" if other["sign_index"] == sun["sign_index"]
                   else f"{sky} ส่วน{thai_planet(other)}อยู่ในราศี{other['sign_name']}")
            sky += (f" ดาวทั้งสองสะท้อน{sun_tone}" if other_tone == sun_tone
                    else f" {sun_tone}ผสานกับ{other_tone}ในดวงกำเนิดของคุณ")
        basis = "หากประมาณตำแหน่งดาวบนท้องฟ้าในวันนั้น" if estimated else "บนท้องฟ้าในเวลานั้น"
        return f"{scene} {basis} {sky} จุดที่เด่นเป็นพิเศษคือ{subject} ดวงกำเนิดนี้สะท้อนว่าคุณเป็นคน{quality}"
    if zh:
        stamp = f"{day.year}年{day.month}月{day.day}日{part}"
        setting = f"在{stamp}的{place}上空，" if place else f"在{stamp}的天空中，"
        if estimated:
            setting += "按出生资料估算，"
    else:
        stamp = f"วันที่ {day.day} {THAI_MONTHS[day.month - 1]} พ.ศ. {day.year + 543}"
        setting = (f"บนท้องฟ้าเหนือ{place}" if place else "บนท้องฟ้า") + (f"ใน{part}ของ" if part else "ใน") + stamp
        setting += " เมื่อลองประมาณจากข้อมูลเกิดที่มี " if estimated else " "

    # Count major planets only. Where a cluster is purely generational, lead with the Sun instead.
    companion = next((points[key] for key in ("moon", "sun", "mercury", "venus", "mars")
                      if key in points and points[key]["sign_index"] != primary["sign_index"]), None)
    first = SIGN_INSTINCTS[primary["sign_index"]][column]
    if zh:
        main = primary["sign_name"] + ("的群星" if cluster else "的太阳")
        if companion:
            second = SIGN_INSTINCTS[companion["sign_index"]][column]
            return f"{setting}{main}与{companion['sign_name']}的{companion['label']}共同勾勒出你的性格底色。你既能{first}，也会{second}。"
        return f"{setting}{main}是你星盘中格外鲜明的一笔。你尤其擅长{first}。"
    main = (f"ดาวหลายดวงรวมตัวกันในราศี{primary['sign_name']}" if cluster else f"ดวงอาทิตย์อยู่ในราศี{primary['sign_name']}")
    if companion:
        second = SIGN_INSTINCTS[companion["sign_index"]][column]
        body = thai_planet(companion)
        return f"{setting}{main} ขณะที่{body}อยู่ในราศี{companion['sign_name']} คุณมัก{first} และยัง{second}ได้ดี"
    return f"{setting}{main} ภาพนี้สะท้อนตัวตนของคุณได้ชัดในเวลาที่คุณ{first}"


CHART_TONES = {
    "zh": {"any": ("突出", "鲜明", "醒目", "显著", "耀眼", "清晰"), "cluster": ("集中", "凝聚", "强盛", "强劲", "极强"),
           "aspect": ("紧密", "紧凑"), "placement": ()},
    "th": {"any": ("โดดเด่น", "เด่นชัด", "เด่น", "ชัดเจน", "สะดุดตา"), "cluster": ("กระจุกตัว", "รวมตัวหนาแน่น"),
           "aspect": ("แนบสนิท", "ใกล้สนิท", "ชิดสนิท"), "placement": ()},
}
CHART_MODIFIERS = {
    "zh": ("格外", "尤其", "相当", "十分", "尤为", "非常", "特别", "颇为", "更为", "较为", "分外", "最为", "颇", "很", "更",
           "也", "亦", "同样", "则", "而", "且", "又", "显得", "显现", "表现", "呈现", "愈发", "、", "，", ","),
    "th": ("เป็นพิเศษ", "อย่าง", "มาก", "อย่างยิ่ง", "ยิ่ง", "ชัด", "ค่อนข้าง", "ที่สุด", "เช่นกัน", "เช่นเดียวกัน",
           "ในขณะที่", "ขณะที่", "ส่วน", "และ", "ก็", "ยิ่งขึ้น", "อีกทั้ง", ","),
}


def highlight_bundle(features, language):
    tones = CHART_TONES[language]
    return {"stage": "lunamu_highlight", "reading": "lunamu-highlight", "language": language,
            "features": [{"subject": f["subject"], "tones": [*tones["any"], *tones[f["kind"]]]} for f in features]}


def saved_highlight(preview):
    if preview:
        line = preview.get("highlight") or preview.get("gemini_highlight")
        if isinstance(line, str) and line.strip():
            return line
    guide = preview.get("lunamu_highlight") if preview else None
    if isinstance(guide, dict) and guide.get("revision") == HIGHLIGHT_REVISION:
        return guide.get("text")
    return None


def highlight_prompt(language):
    rules = ('Return JSON with a single string field "text": one short observation of the supplied natal chart. '
             'Start with the first subject. Copy each subject verbatim, once, in the supplied order. After each subject '
             'use one of its listed tones, optionally with a natural intensifier. Chart configurations are the only '
             'subjects. End after the final descriptor. Omit interpretations, personality, everyday actions and advice. ')
    if language == "zh":
        return rules + "用自然的简体中文，以星盘配置直接起句。两小句用逗号相连，允许用“格外”“尤为”“同样”等程度词，以一个句号收尾。"
    return rules + "เขียนภาษาไทย เริ่มด้วยชื่อองค์ประกอบแรกตามที่ให้มา เชื่อมสองวลีด้วย ส่วน หรือ ขณะที่ จบที่ลักษณะขององค์ประกอบที่สอง"


def validate_highlight(raw, bundle):
    try:
        story = json.loads(raw)
    except (TypeError, ValueError):
        story = None
    if not isinstance(story, dict):
        raise InvalidBaziReport("highlight_text")
    line = story.get("text")
    if not isinstance(line, str):
        raise InvalidBaziReport("highlight_text")
    line = line.strip().removesuffix("。").removesuffix(".")
    lang = bundle["language"]
    if not 6 <= len(line) <= (80 if lang == "zh" else 195) or not language_matches(line, lang) or "\n" in line:
        raise InvalidBaziReport("highlight_one_sentence")
    rest = line
    features = bundle["features"]
    for index, feature in enumerate(features):
        if not rest.startswith(feature["subject"]):
            raise InvalidBaziReport("highlight_evidence")
        rest = rest[len(feature["subject"]):]
        if index + 1 < len(features):
            modifier, following, tail = rest.partition(features[index + 1]["subject"])
            rest = following + tail
        else:
            modifier = rest
        # Only degree words and chart descriptors may surround the exact astronomical subjects.
        words = sorted((*feature["tones"], *CHART_MODIFIERS[lang]), key=len, reverse=True)
        extra = re.sub("|".join(map(re.escape, words)), "", modifier)
        if extra.strip(" ") or not any(tone in modifier for tone in feature["tones"]):
            raise InvalidBaziReport("highlight_chart_wording")
    return {"text": line + ("。" if lang == "zh" else "")}


def editorial_reading(answers, view, language, aspect_names, forecast, timezone, planet_reading):
    zh = language == "zh"
    i = 0 if zh else 1
    join = "" if zh else " "
    points = {p["id"]: p for p in view["planets"]}
    sun = points["sun"]
    lenses = LENSES[answers["gender"]]
    inner = next((p for p in lenses if p != "sun" and p in points), "mercury")
    lens = points[inner]
    goal_ids = answers["goals"]
    relation, element, color = answers["relationship"], reading_element(answers, sun), answers.get("color")
    anchors = {GOALS[key][2] for key in goal_ids} | set(lenses)

    def placement(p):
        return f"{p['label']}落在{p['sign_name']}" if zh else f"{p['label']}อยู่ในราศี{p['sign_name']}"

    def aspect_fact(pair):
        left, right = (points[pair[key]]["label"] for key in ("planet1", "planet2"))
        aspect = aspect_names[pair["type"]]
        return (f"{left}与{right}成{aspect}，相位偏差 {pair['orb']:.2f}°。" if zh else
                f"{left}ทำมุม{aspect}กับ{right} ห่างจากมุมสนิท {pair['orb']:.2f}°")

    def aspect_story(pair):
        a, b = (MOTIVES[pair[key]][i] for key in ("planet1", "planet2"))
        if pair["type"] in {"square", "opposition"}:
            return (f"在这样的对话里，你可能一边想{a}，一边又想{b}。下次话到嘴边时，听听自己先说出了哪一边。" if zh else
                    f"ในบทสนทนาแบบนี้ ด้านหนึ่งคุณอาจอยาก{a} อีกด้านก็อยาก{b} ครั้งหน้าลองฟังดูว่าความต้องการด้านไหนได้พูดก่อน")
        return (f"你可以回想一次做得格外顺手的事，是不是刚想{a}，就自然地知道该怎样{b}？" if zh else
                f"ลองนึกถึงครั้งที่ทำอะไรได้คล่องเป็นพิเศษ ตอนที่อยาก{a} คุณมองออกด้วยไหมว่าจะ{b}อย่างไร")

    title, scene = PORTRAITS[sun["sign_index"]][i]
    portrait = {"revision": VOICE_REVISION, "title": title, "text": join.join([scene, SIGN_RHYTHMS[lens["sign_index"] % 4][i]])}
    passages = []

    def write(key, heading, *sentences):
        passages.append({"key": key, "title": heading, "text": join.join(sentences)})

    talent_title, talent_scene = TALENTS[element][i]
    supporting = chosen_aspect(view["aspects"], {"trine", "sextile", "conjunction"}, anchors | {ELEMENTS[element][2]})
    if supporting:
        talent_fact = join.join([aspect_fact(supporting), aspect_story(supporting)])
    else:
        point = points.get(ELEMENTS[element][2], sun)
        talent_fact = ((f"星盘里{placement(point)}。" if zh else f"ในดวงของคุณ {placement(point)}") + join +
                       SIGN_RHYTHMS[point["sign_index"] % 4][i])
    write("element", talent_title, talent_scene, talent_fact)

    relational_title, relational_scene = RELATIONSHIP_STORIES[relation][i]
    friction = chosen_aspect(view["aspects"], {"square", "opposition"}, {"moon", "venus", "mercury", RELATIONSHIPS[relation][2]})
    if friction:
        write("relationship", relational_title, relational_scene, aspect_fact(friction), aspect_story(friction))
    else:
        point = points.get(RELATIONSHIPS[relation][2], sun)
        grounded = f"你的{placement(point)}。" if zh else f"ในดวงของคุณ {placement(point)}"
        write("relationship", relational_title, relational_scene, grounded)

    for goal in goal_ids:
        goal_scene = GOAL_STORIES[goal][i]
        if goal == "marriage" and relation == "married":
            goal_scene = ("你已经结婚，也把婚姻放在未来的目标里。回想当初两个人最盼望的一个普通日子，今天哪一小部分还值得重新安排？" if zh else
                          "คุณแต่งงานแล้วและยังให้ความสำคัญกับชีวิตคู่ ลองนึกถึงวันธรรมดาที่เคยอยากมีด้วยกัน วันนี้มีส่วนไหนที่อยากชวนกันจัดขึ้นอีกครั้ง")
        write("goal_" + goal, GOALS[goal][i], goal_scene)

    # Prefer a goal related to the reading element or chosen colour.
    anchors = preference_planets(element, color)
    goal = next((g for g in goal_ids if GOALS[g][2] in anchors), goal_ids[0])
    goal_name = GOALS[goal][i]
    step = GOAL_ACTIONS[goal][i]
    if goal == "marriage" and relation in {"single", "seeking", "recentlySeparated", "complicated"}:
        step = ("写下你向往的婚姻里，一件希望共同承担的事和一件想继续独立做的事。" if zh else
                "ลองเขียนสองเรื่องในชีวิตคู่ที่คุณหวังไว้ เรื่องหนึ่งที่อยากรับผิดชอบด้วยกัน และอีกเรื่องที่ยังอยากทำได้ด้วยตัวเอง")
    pair = next((pair for pair in SHARED_ACTIONS if goal in pair and set(pair) <= set(goal_ids)), None)
    action_title = (f"这周，给「{goal_name}」留一点时间" if zh else f"สัปดาห์นี้ ลองกันเวลาให้เรื่อง{goal_name}")
    if pair:
        action_title, step = SHARED_ACTIONS[pair][i]
    if color:
        write("color", action_title, step, COLOR_CUES[color][i])
    else:
        write("goal_action", action_title, step)

    # Report dates use the person's local time. The saved provider window keeps a claimed report reproducible.
    events = forecast.get("events", []) if view["precision"] == "exact" and forecast.get("state") == "ready" else []
    matches = [e for e in events if e["target"].lower() in {GOALS[g][2] for g in goal_ids}]
    if matches:
        event = min(matches, key=lambda e: (-e["significance"], e["orb"], e["datetime"]))
        day = datetime.fromisoformat(event["datetime"].replace("Z", "+00:00")).astimezone(ZoneInfo(timezone)).date()
        body, target = (points[event[key].lower()]["label"] for key in ("body", "target"))
        aspect = aspect_names[event["aspect"].lower()]
        related = next(g for g in goal_ids if GOALS[g][2] == event["target"].lower())
        if zh:
            stamp = f"{day.year}年{day.month}月{day.day}日"
            window = f"按你的出生地时区，{stamp}，行运{body}与本命{target}成{aspect}，相位偏差 {event['orb']:.2f}°。"
            reflection = f"你在意「{GOALS[related][i]}」。可以把这天留作回看进度的日子，到时写下一件已经有回应的事，再决定力气往哪里用。"
        else:
            stamp = f"{day.day} {THAI_MONTHS[day.month - 1]} {day.year + 543}"
            window = f"วันที่ {stamp} ตามเขตเวลาสถานที่เกิด {body}จรทำมุม{aspect}กับ{target}ในดวงกำเนิด ห่างจากมุมสนิท {event['orb']:.2f}°"
            reflection = f"คุณให้ความสำคัญกับเรื่อง{GOALS[related][i]} ลองใช้วันนี้ทบทวนว่าเรื่องไหนเริ่มมีเสียงตอบรับ แล้วค่อยเลือกว่าจะทุ่มแรงให้ตรงไหนต่อ"
        write("timing", "近期值得记下的一天" if zh else "วันหนึ่งที่น่าจดไว้ทบทวน", window, reflection)
    for body in lenses:
        if body in points:
            write("lens_" + body, points[body]["label"], placement(points[body]) + ("。" if zh else ""), planet_reading(body))
    return portrait, passages
