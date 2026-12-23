"""Thai labels for the China birthplace directory."""

import re

from pypinyin import Style, lazy_pinyin
from wunsen import ThapSap


# Established Thai spellings take precedence over Mandarin transliteration.
THAI_NAMES = {
    '北京市': 'ปักกิ่ง',
    '天津市': 'นครเทียนจิน',
    '河北省': 'มณฑลเหอเป่ย์',
    '山西省': 'มณฑลชานซี',
    '内蒙古自治区': 'เขตปกครองตนเองมองโกเลียใน',
    '辽宁省': 'มณฑลเหลียวหนิง',
    '吉林省': 'มณฑลจี๋หลิน',
    '黑龙江省': 'มณฑลเฮย์หลงเจียง',
    '上海市': 'เซี่ยงไฮ้',
    '江苏省': 'มณฑลเจียงซู',
    '浙江省': 'มณฑลเจ้อเจียง',
    '安徽省': 'มณฑลอานฮุย',
    '福建省': 'มณฑลฝูเจี้ยน',
    '江西省': 'มณฑลเจียงซี',
    '山东省': 'มณฑลชานตง',
    '河南省': 'มณฑลเหอหนาน',
    '湖北省': 'มณฑลหูเป่ย์',
    '湖南省': 'มณฑลหูหนาน',
    '广东省': 'มณฑลกวางตุ้ง',
    '广西壮族自治区': 'เขตปกครองตนเองกว่างซีจ้วง',
    '海南省': 'มณฑลไห่หนาน',
    '重庆市': 'นครฉงชิ่ง',
    '四川省': 'มณฑลเสฉวน',
    '贵州省': 'มณฑลกุ้ยโจว',
    '云南省': 'มณฑลยูนนาน',
    '西藏自治区': 'เขตปกครองตนเองทิเบต',
    '陕西省': 'มณฑลส่านซี',
    '甘肃省': 'มณฑลกานซู่',
    '青海省': 'มณฑลชิงไห่',
    '宁夏回族自治区': 'เขตปกครองตนเองหนิงเซี่ยหุย',
    '新疆维吾尔自治区': 'เขตปกครองตนเองซินเจียงอุยกูร์',
    '香港特别行政区': 'ฮ่องกง',
    '澳门特别行政区': 'มาเก๊า',
    '台湾省': 'ไต้หวัน',
    '呼和浩特市': 'เมืองฮูฮอต',
    '哈尔滨市': 'เมืองฮาร์บิน',
    '厦门市': 'เมืองเซี่ยเหมิน',
    '青岛市': 'เมืองชิงเต่า',
    '武汉市': 'เมืองอู่ฮั่น',
    '广州市': 'กว่างโจว',
    '深圳市': 'เมืองเซินเจิ้น',
    '汕头市': 'เมืองซัวเถา',
    '成都市': 'เฉิงตู',
    '西双版纳傣族自治州': 'เขตปกครองตนเองสิบสองปันนา',
    '拉萨市': 'เมืองลาซา',
    '西安市': 'เมืองซีอาน',
    '乌鲁木齐市': 'เมืองอุรุมชี',
    '喀什市': 'เมืองคัชการ์',
    '台北市': 'ไทเป',
    '新北市': 'นิวไทเป',
    '桃园市': 'เถาหยวน',
    '台中市': 'ไถจง',
    '台南市': 'ไถหนาน',
    '高雄市': 'เกาสง',
    '海淀区': 'เขตไห่เตี้ยน',
    '怀柔区': 'เขตหวยโหรว',
    '南山区': 'เขตหนานซาน',
    '湾仔区': 'เขตหว่านไจ๋',
    '深水埗区': 'เขตซัมซุยโป',
    '黄大仙区': 'เขตหว่องไท่ซิน',
    '沙田区': 'เขตซาถิ่น',
    '西贡区': 'เขตไซกุง',
    '离岛区': 'เขตหมู่เกาะ',
    '路氹城': 'โคไท',
}

# Match longer administrative endings before their one-character equivalents.
ADMINISTRATIVE_PREFIXES = {
    '特别行政区': 'เขตบริหารพิเศษ',
    '自治区': 'เขตปกครองตนเอง',
    '自治州': 'เขตปกครองตนเอง',
    '自治县': 'อำเภอปกครองตนเอง',
    '自治旗': 'เขตปกครองตนเอง',
    '地区': 'เขต',
    '堂区': 'เขต',
    '林区': 'เขตป่าไม้',
    '新区': 'เขตใหม่',
    '省': 'มณฑล',
    '市': 'เมือง',
    '区': 'เขต',
    '县': 'อำเภอ',
    '旗': 'เขต',
    '盟': 'เขต',
    '乡': 'ตำบล',
    '镇': 'เมือง',
}

PINYIN_TO_THAI = ThapSap('zh', system='RI49', option={'sandhi': False})


def thai_region_name(name, aliases=()):
    if name in THAI_NAMES:
        return THAI_NAMES[name]

    suffix = next((ending for ending in ADMINISTRATIVE_PREFIXES if len(name) > len(ending) and name.endswith(ending)), '')
    stem = name.removesuffix(suffix)
    if suffix in {'自治州', '自治县', '自治旗'}:
        # The source often includes a short name without the list of ethnic groups.
        stem = min((alias for alias in aliases if alias and stem.startswith(alias)), key=len, default=stem)
    pinyin = ' '.join(lazy_pinyin(stem, style=Style.TONE3))
    transliteration = ''.join(PINYIN_TO_THAI.thap(pinyin).split()).replace('ฺ', '')
    if not re.fullmatch(r'[\u0e01-\u0e5b]+', transliteration):
        raise ValueError(f'Could not transliterate Chinese region {name}: {pinyin}')
    return ADMINISTRATIVE_PREFIXES.get(suffix, '') + transliteration
