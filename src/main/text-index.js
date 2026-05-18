"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const PUNCTUATION_RE = /[\s\r\n\t.,;:!?'"`~@#$%^&*()[\]{}<>_\-+=\\/|，\u3002；：！？、（）《》〈〉「」『』【】〔〕—–“”‘’·]+/g;
const LATIN_WORD_RE = /[a-z0-9]+/gi;
const EQUIVALENT_GROUPS = [
    '後后', '裡裏里', '臺台', '為爲为', '於于', '與与', '學学', '國国', '經经', '書书',
    '説說说悅悦', '萬万', '無无', '開开', '長长', '廣广', '樂乐', '禮礼', '義义', '聖圣',
    '賢贤', '齊齐', '觀观', '見见', '聞闻', '詩诗', '論论', '語语', '記记', '傳传',
    '註注', '釋释', '體体', '異异', '數数', '處处', '舉举', '當当', '從从', '復复',
    '發发', '雲云', '氣气', '歷历', '歲岁', '時时', '歸归', '來来', '東东', '馬马',
    '魚鱼', '鳥鸟', '龍龙', '龜龟', '貝贝', '頁页', '貴贵', '買买', '賣卖', '還还',
    '遠远', '過过', '遷迁', '遺遗', '適适', '選选', '這这', '進进', '邊边', '鄉乡',
    '鄰邻', '關关', '陰阴', '陽阳', '階阶', '陳陈', '隱隐', '難难', '離离', '雜杂',
    '雙双', '雞鸡', '麥麦', '黃黄', '點点', '齒齿', '眾众', '餘余', '併并', '劃划',
    '準准', '鬥斗', '啟启', '敘叙', '勸劝', '蟲虫', '債债', '彌弥', '盡尽', '務务',
    '師师', '門门', '問问', '閑闲', '間间', '閣阁', '陸陆', '隨随', '險险', '靈灵',
    '類类', '顯显', '風风', '飛飞', '飢饥', '飯饭', '飲饮', '館馆', '驅驱', '驚惊',
    '驗验', '鬱郁', '魯鲁', '鮮鲜', '鹽盐', '麗丽', '麽么', '黨党', '歸归', '歐欧',
    '區区', '華华', '協协', '單单', '厭厌', '嚴严', '圓圆', '塵尘', '壞坏', '壽寿',
    '夾夹', '奪夺', '婦妇', '孫孙', '寧宁', '寶宝', '將将', '專专', '尋寻', '對对',
    '導导', '層层', '嶺岭', '幣币', '幫帮', '廟庙', '廠厂', '張张', '彈弹', '徵征',
    '憂忧', '懷怀', '懸悬', '戰战', '戲戏', '戶户', '揚扬', '換换', '據据', '擇择',
    '擔担', '據据', '攝摄', '擾扰', '攜携', '敵敌', '斷断', '暢畅', '會会', '條条',
    '樓楼', '標标', '樹树', '機机', '權权', '歡欢', '歲岁', '殘残', '殺杀', '殼壳',
    '氣气', '漢汉', '湯汤', '溫温', '滅灭', '潔洁', '潤润', '濟济', '燈灯', '爭争',
    '爾尔', '牆墙', '獨独', '獻献', '環环', '產产', '畢毕', '畫画', '療疗', '盧卢',
    '盜盗', '盤盘', '眞真', '矯矫', '礙碍', '禪禅', '穀谷', '窮穷', '竊窃', '筆笔',
    '節节', '簡简', '糧粮', '紅红', '紛纷', '紙纸', '絕绝', '統统', '絲丝', '維维',
    '緣缘', '縣县', '縱纵', '總总', '繼继', '纖纤', '缺闕阙', '羅罗', '罷罢', '習习',
    '翰翰', '聽听', '職职', '聯联', '聲声', '肅肃', '脈脉', '腦脑', '臨临', '興兴',
    '舊旧', '艱艰', '藝艺', '莊庄', '萬万', '葉叶', '著着', '藥药', '處处', '號号',
    '虛虚', '術术', '補补', '製制', '複复', '視视', '覺觉', '覽览', '親亲', '計计',
    '訂订', '訓训', '託托', '記记', '訟讼', '設设', '許许', '訴诉', '診诊', '詞词',
    '詠咏', '試试', '詔诏', '該该', '詳详', '誠诚', '話话', '誕诞', '認认', '誘诱',
    '語语', '誤误', '說说悅悦', '請请', '諸诸', '諾诺', '謀谋', '謂谓', '謹谨', '證证',
    '識识', '譯译', '讀读', '變变', '讓让', '豐丰', '豈岂', '貧贫', '貨货', '責责',
    '賢贤', '質质', '贊赞', '趙赵', '跡迹', '踐践', '躍跃', '軀躯', '車车', '軍军',
    '軒轩', '較较', '載载', '輕轻', '輔辅', '輝辉', '輪轮', '轉转', '辭辞', '農农',
    '達达', '遲迟', '遷迁', '遙遥', '遞递', '避辟', '還还', '邁迈', '郵邮', '鄭郑',
    '醫医', '針针', '鈔钞', '鉅巨', '銀银', '銅铜', '錢钱', '錄录', '錯错', '鎮镇',
    '鏡镜', '鐵铁', '鑑鉴', '長长', '門门', '閉闭', '閒闲', '閩闽', '闊阔', '隊队',
    '雖虽', '雙双', '雜杂', '雞鸡', '離离', '難难', '電电', '霧雾', '霽霁', '韋韦',
    '韓韩', '韻韵', '項项', '順顺', '須须', '頌颂', '預预', '領领', '顏颜', '願愿',
    '類类', '顧顾', '顯显', '風风', '飄飘', '館馆', '驅驱', '驛驿', '驗验', '體体',
    '髮发', '鬥斗', '魚鱼', '魯鲁', '鮮鲜', '鳥鸟', '鳳凤', '鳴鸣', '鶴鹤', '鹽盐',
    '齋斋', '齊齐', '齒齿', '龍龙'
];
const EQUIVALENT_MAP = new Map();
for (const group of EQUIVALENT_GROUPS) {
    const chars = [...group];
    const canonical = chars[chars.length - 1];
    for (const char of chars) {
        EQUIVALENT_MAP.set(char, canonical);
    }
}
function foldHistoricalChars(value) {
    return [...String(value || '')].map((char) => EQUIVALENT_MAP.get(char) || char).join('');
}
function normalizeText(value) {
    return foldHistoricalChars(String(value || '').normalize('NFKC').toLowerCase())
        .replace(PUNCTUATION_RE, '');
}
function normalizeExactText(value) {
    return String(value || '').normalize('NFKC').toLowerCase()
        .replace(PUNCTUATION_RE, '');
}
function uniqueTermsForText(value) {
    const normalized = normalizeText(value);
    const terms = new Set();
    const maxGram = 3;
    for (let size = 1; size <= maxGram; size += 1) {
        if (normalized.length >= size) {
            for (let index = 0; index <= normalized.length - size; index += 1) {
                terms.add(normalized.slice(index, index + size));
            }
        }
    }
    const raw = foldHistoricalChars(String(value || '').toLowerCase());
    for (const match of raw.matchAll(LATIN_WORD_RE)) {
        terms.add(match[0]);
    }
    return [...terms].filter(Boolean);
}
function termsForQuery(query) {
    const normalized = normalizeText(query);
    if (!normalized)
        return [];
    if (normalized.length <= 3)
        return [normalized];
    const terms = [];
    for (let index = 0; index <= normalized.length - 3; index += 1) {
        terms.push(normalized.slice(index, index + 3));
    }
    return [...new Set(terms)];
}
function tokenizeQuery(query) {
    const tokens = [];
    const source = String(query || '');
    let index = 0;
    while (index < source.length) {
        const char = source[index];
        if (/\s/.test(char)) {
            index += 1;
            continue;
        }
        if (char === '|') {
            tokens.push({ type: 'or', value: '|' });
            index += 1;
            continue;
        }
        if (char === '"') {
            let value = '';
            index += 1;
            while (index < source.length) {
                if (source[index] === '"' && source[index - 1] !== '\\')
                    break;
                value += source[index];
                index += 1;
            }
            tokens.push({ type: 'term', value: value.replace(/\\"/g, '"'), phrase: true });
            index += 1;
            continue;
        }
        if (char === '/') {
            let value = '';
            index += 1;
            while (index < source.length) {
                if (source[index] === '/' && source[index - 1] !== '\\')
                    break;
                value += source[index];
                index += 1;
            }
            if (index < source.length && value) {
                tokens.push({ type: 'regex', value });
                index += 1;
                continue;
            }
            tokens.push({ type: 'term', value: '/' });
            continue;
        }
        let value = '';
        while (index < source.length && !/\s/.test(source[index]) && source[index] !== '|') {
            value += source[index];
            index += 1;
        }
        tokens.push({ type: 'term', value });
    }
    return tokens.filter((token) => token.value);
}
function parseProximity(value) {
    const match = String(value || '').match(/^(.+?)~(\d{1,3})(.+)$/);
    if (!match)
        return null;
    const left = match[1].trim();
    const distance = Number(match[2]);
    const right = match[3].trim();
    if (!left || !right || !Number.isFinite(distance))
        return null;
    return { left, right, distance: Math.max(0, Math.min(200, distance)) };
}
function emptyGroup() {
    return {
        required: [],
        excluded: [],
        regexes: [],
        proximity: []
    };
}
function buildSearchPlan(query) {
    const groups = [emptyGroup()];
    const tokens = tokenizeQuery(query);
    for (const token of tokens) {
        if (token.type === 'or') {
            groups.push(emptyGroup());
            continue;
        }
        const group = groups[groups.length - 1];
        if (token.type === 'regex') {
            try {
                group.regexes.push(new RegExp(token.value, 'iu'));
            }
            catch {
                group.required.push(token.value);
            }
            continue;
        }
        let value = token.value;
        let excluded = false;
        if (value.startsWith('-') && value.length > 1) {
            excluded = true;
            value = value.slice(1);
        }
        const proximity = parseProximity(value);
        if (proximity && !excluded) {
            group.proximity.push(proximity);
            continue;
        }
        if (excluded)
            group.excluded.push(value);
        else
            group.required.push(value);
    }
    return {
        original: String(query || ''),
        groups: groups.filter((group) => {
            return group.required.length || group.excluded.length || group.regexes.length || group.proximity.length;
        })
    };
}
function splitQuery(query) {
    const plan = buildSearchPlan(query);
    const terms = [];
    for (const group of plan.groups) {
        terms.push(...group.required);
        for (const item of group.proximity) {
            terms.push(item.left, item.right);
        }
    }
    return terms.filter(Boolean);
}
function containsNormalized(normalizedText, term, options = {}) {
    const normalizedTerm = options.exact ? normalizeExactText(term) : normalizeText(term);
    return Boolean(normalizedTerm) && normalizedText.includes(normalizedTerm);
}
function matchesProximity(normalizedText, item, options = {}) {
    const left = options.exact ? normalizeExactText(item.left) : normalizeText(item.left);
    const right = options.exact ? normalizeExactText(item.right) : normalizeText(item.right);
    if (!left || !right)
        return false;
    let leftIndex = normalizedText.indexOf(left);
    while (leftIndex >= 0) {
        const searchStart = leftIndex + left.length;
        const rightIndex = normalizedText.indexOf(right, searchStart);
        if (rightIndex >= 0 && rightIndex - searchStart <= item.distance)
            return true;
        leftIndex = normalizedText.indexOf(left, leftIndex + 1);
    }
    let rightIndex = normalizedText.indexOf(right);
    while (rightIndex >= 0) {
        const searchStart = rightIndex + right.length;
        leftIndex = normalizedText.indexOf(left, searchStart);
        if (leftIndex >= 0 && leftIndex - searchStart <= item.distance)
            return true;
        rightIndex = normalizedText.indexOf(right, rightIndex + 1);
    }
    return false;
}
function groupMatches(text, group, options = {}) {
    const rawText = String(text || '');
    const normalized = options.exact ? normalizeExactText(rawText) : normalizeText(rawText);
    for (const term of group.excluded) {
        if (containsNormalized(normalized, term, options))
            return false;
    }
    for (const term of group.required) {
        if (!containsNormalized(normalized, term, options))
            return false;
    }
    for (const regex of group.regexes) {
        regex.lastIndex = 0;
        if (!regex.test(rawText) && !regex.test(normalized))
            return false;
    }
    for (const item of group.proximity) {
        if (!matchesProximity(normalized, item, options))
            return false;
    }
    return Boolean(group.required.length || group.regexes.length || group.proximity.length);
}
function textMatchesQuery(text, query, options = {}) {
    const plan = typeof query === 'string' ? buildSearchPlan(query) : query;
    if (!plan.groups.length)
        return false;
    return plan.groups.some((group) => groupMatches(text, group, options));
}
function positiveTermsForGroup(group) {
    const positive = [];
    positive.push(...group.required);
    for (const item of group.proximity) {
        positive.push(item.left, item.right);
    }
    return positive;
}
function candidateTermGroupsForPlan(plan) {
    const groups = plan.groups || [];
    const termGroups = [];
    for (const group of groups) {
        const terms = new Set();
        for (const positive of positiveTermsForGroup(group)) {
            for (const term of termsForQuery(positive)) {
                terms.add(term);
            }
        }
        if (terms.size)
            termGroups.push([...terms]);
    }
    return termGroups;
}
function candidateTermsForPlan(plan) {
    return [...new Set(candidateTermGroupsForPlan(plan).flat())];
}
function scoreSearchResult(text, query, options = {}) {
    const plan = typeof query === 'string' ? buildSearchPlan(query) : query;
    const normalized = options.exact ? normalizeExactText(text) : normalizeText(text);
    let best = 0;
    for (const group of plan.groups) {
        if (!groupMatches(text, group, options))
            continue;
        let score = 1;
        for (const term of group.required) {
            const normalizedTerm = options.exact ? normalizeExactText(term) : normalizeText(term);
            let index = normalized.indexOf(normalizedTerm);
            while (normalizedTerm && index >= 0) {
                score += Math.max(1, normalizedTerm.length);
                index = normalized.indexOf(normalizedTerm, index + Math.max(1, normalizedTerm.length));
            }
        }
        score += group.regexes.length * 3;
        score += group.proximity.length * 4;
        best = Math.max(best, score);
    }
    return best;
}
function makeSnippet(text, query, radius = 42) {
    const source = String(text || '');
    const compactSource = source.replace(/\s+/g, ' ').trim();
    if (!compactSource)
        return '';
    const normalizedSource = normalizeText(compactSource);
    const terms = splitQuery(query);
    const firstPart = terms.find((term) => normalizeText(term)) || query;
    const normalizedNeedle = normalizeText(firstPart);
    const hit = normalizedNeedle ? normalizedSource.indexOf(normalizedNeedle) : -1;
    if (hit < 0) {
        return compactSource.slice(0, radius * 2);
    }
    const start = Math.max(0, hit - radius);
    const end = Math.min(compactSource.length, hit + normalizedNeedle.length + radius);
    const prefix = start > 0 ? '...' : '';
    const suffix = end < compactSource.length ? '...' : '';
    return `${prefix}${compactSource.slice(start, end)}${suffix}`;
}
module.exports = {
    buildSearchPlan,
    candidateTermGroupsForPlan,
    candidateTermsForPlan,
    foldHistoricalChars,
    makeSnippet,
    normalizeExactText,
    normalizeText,
    scoreSearchResult,
    termsForQuery,
    textMatchesQuery,
    uniqueTermsForText
};
