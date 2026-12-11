// Shared by the web app (loaded as a classic script) and the ingest-sms edge function (imported as a module).
// Parses M-Pesa and bank alert messages into FreedomFi transactions.
(function (root) {
    'use strict';

    const CATEGORY_KEYWORDS = {
        expense: {
            'Housing': ['rent', 'landlord', 'mortgage', 'caretaker', 'service charge'],
            'Food & Dining': ['naivas', 'carrefour', 'quickmart', 'chandarana', 'magunas', 'cleanshelf', 'shoprite', 'supermarket', 'grocer', 'groceries', 'restaurant', 'cafe', 'coffee', 'java house', 'artcaffe', 'kfc', 'pizza', 'chicken inn', 'burger', 'glovo', 'uber eats', 'bolt food', 'butchery', 'bakery', 'food'],
            'Transport': ['uber', 'bolt', 'little cab', 'fuel', 'petrol', 'diesel', 'shell', 'totalenergies', 'rubis', 'matatu', 'fare', 'parking', 'sgr', 'kenya airways', 'jambojet', 'airline'],
            'Utilities': ['kplc', 'kenya power', 'prepaid', 'postpaid', 'token', 'tokens', 'water', 'zuku', 'faiba', 'safaricom home', 'internet', 'wifi', 'airtime', 'bundles'],
            'Entertainment': ['netflix', 'showmax', 'dstv', 'gotv', 'startimes', 'spotify', 'youtube', 'apple music', 'cinema', 'imax', 'sportpesa', 'betika', 'odibets'],
            'Health': ['pharmacy', 'chemist', 'hospital', 'clinic', 'medical', 'nhif', 'sha', 'goodlife', 'aga khan', 'dental'],
            'Education': ['school', 'university', 'college', 'tuition', 'helb', 'textbook', 'bookshop', 'udemy', 'coursera'],
            'Insurance': ['insurance', 'assurance', 'jubilee', 'britam', 'cic', 'madison', 'old mutual', 'aar'],
            'Shopping': ['jumia', 'kilimall', 'amazon', 'shop', 'store', 'mall', 'boutique', 'fashion', 'electronics', 'hardware'],
            'Personal': ['salon', 'barber', 'kinyozi', 'spa', 'gym', 'fitness', 'beauty', 'cosmetics']
        },
        income: {
            'Salary': ['salary', 'payroll', 'wages', 'net pay'],
            'Freelance': ['freelance', 'upwork', 'fiverr', 'invoice', 'consulting'],
            'Investments': ['dividend', 'interest', 'investment', 'money market', 'mmf', 'unit trust', 'treasury'],
            'Side Hustle': ['business', 'sales']
        }
    };

    const KEYWORD_PATTERNS = {};
    Object.entries(CATEGORY_KEYWORDS).forEach(([type, groups]) => {
        KEYWORD_PATTERNS[type] = Object.entries(groups).map(([category, words]) => ({
            category,
            pattern: new RegExp('(?:^|[^a-z0-9])(?:' + words.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')(?=$|[^a-z0-9])')
        }));
    });

    function detectCategory(text, type) {
        const lower = (text || '').toLowerCase();
        if (type === 'expense' && /\bwithdraw/.test(lower)) return 'Other';
        const match = (KEYWORD_PATTERNS[type] || []).find(entry => entry.pattern.test(lower));
        if (match) return match.category;
        return type === 'income' ? 'Other Income' : 'Other';
    }

    const AMOUNT_PATTERN = /(?:\bKSh|\bKES|\bUSD|US\$|\bEUR|\bGBP|\bZAR|\bINR|\bR(?=\s?\d)|\$|€|£|₹|¥)\s?([0-9][0-9,]*(?:\.[0-9]{1,2})?)|\b([0-9][0-9,]*\.[0-9]{2})\s?(?:KES|KSh|USD|EUR|GBP|ZAR|INR)\b/gi;
    const NON_TRANSACTION_AMOUNT_CONTEXT = /balance|\bbal\b|(?:transaction|service|withdrawal) (?:cost|fee|charge)|limit|transact within|fuliza/;
    const STRONG_INCOME_PATTERN = /\b(?:received|credited|deposited|refund(?:ed)?|reversal)\b/g;
    const STRONG_EXPENSE_PATTERN = /\b(?:sent to|paid to|debited|spent|withdraw(?:n)?|bought|purchase[d]?|charged|transferred to)\b/g;
    const FAILED_PATTERN = /\b(?:failed|insufficient funds|declined|unsuccessful)\b/i;
    const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

    function extractAmount(text) {
        AMOUNT_PATTERN.lastIndex = 0;
        let match;
        while ((match = AMOUNT_PATTERN.exec(text)) !== null) {
            const context = text.slice(Math.max(0, match.index - 40), match.index).toLowerCase();
            if (NON_TRANSACTION_AMOUNT_CONTEXT.test(context)) continue;
            const value = parseFloat((match[1] || match[2]).replace(/,/g, ''));
            if (value > 0) return value;
        }
        return null;
    }

    function firstMatchIndex(pattern, text) {
        pattern.lastIndex = 0;
        const match = pattern.exec(text);
        return match ? match.index : -1;
    }

    function detectType(text) {
        const lower = text.toLowerCase();
        const incomeAt = firstMatchIndex(STRONG_INCOME_PATTERN, lower);
        const expenseAt = firstMatchIndex(STRONG_EXPENSE_PATTERN, lower);
        if (incomeAt >= 0 && (expenseAt < 0 || incomeAt < expenseAt)) return 'income';
        if (expenseAt >= 0) return 'expense';
        if (/\bsalary\b/.test(lower)) return 'income';
        if (/\b(?:paid|payment)\b/.test(lower)) return 'expense';
        return null;
    }

    function toDateString(year, month, day) {
        const d = new Date(year, month - 1, day);
        if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null;
        return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }

    function normalizeYear(year) { return year < 100 ? 2000 + year : year; }

    function extractDate(text) {
        let m = text.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
        if (m) return toDateString(+m[1], +m[2], +m[3]);
        m = text.match(/\b(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})\b/);
        if (m) {
            let day = +m[1], month = +m[2];
            if (month > 12 && day <= 12) [day, month] = [month, day];
            return toDateString(normalizeYear(+m[3]), month, day);
        }
        m = text.match(/\b(\d{1,2})(?:st|nd|rd|th)?[\s-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[\s,-]+(\d{2,4})\b/i);
        if (m) return toDateString(normalizeYear(+m[3]), MONTHS.indexOf(m[2].toLowerCase()) + 1, +m[1]);
        m = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i);
        if (m) return toDateString(+m[3], MONTHS.indexOf(m[1].toLowerCase()) + 1, +m[2]);
        return null;
    }

    function extractReference(text) {
        let m = text.match(/^\s*((?=[A-Z]*\d)[A-Z0-9]{10})\s+[Cc]onfirmed/);
        if (m) return m[1];
        m = text.match(/\b(?:ref(?:erence)?(?:\s*no)?|txn(?:\s*id)?|transaction\s*id)[\s:.#]*([A-Z0-9]{6,})\b/i);
        return m ? m[1].toUpperCase() : null;
    }

    function cleanName(raw) {
        let name = raw.replace(/\s+/g, ' ').replace(/[\s.,;:-]+$/, '').trim();
        if (name.length > 60) name = name.slice(0, 60).trim();
        const letters = name.replace(/[^A-Za-z]/g, '');
        if (letters && letters === letters.toUpperCase()) {
            name = name.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
        }
        return name;
    }

    const NAME_STOPWORDS = /^(?:your|you|a\/c|account|acc|the|card|mobile|m-pesa|mpesa)\b/i;
    const PHONE_OR_TAIL = '(?=\\s+\\+?\\d[\\d*]{7,12}|\\s+for account|\\.?\\s+on\\s+\\d|\\.\\s|\\.$|,|$)';

    function extractCounterparty(text, type) {
        const lower = text.toLowerCase();
        if (/\bwithdraw/.test(lower)) return 'Cash withdrawal';
        if (/\bairtime\b/.test(lower) && type === 'expense') return 'Airtime purchase';
        const directPatterns = [
            new RegExp('sent to\\s+(.+?)' + PHONE_OR_TAIL, 'i'),
            new RegExp('paid to\\s+(.+?)' + PHONE_OR_TAIL, 'i'),
            new RegExp('received\\b.*?\\bfrom\\s+(.+?)' + PHONE_OR_TAIL, 'i')
        ];
        for (const pattern of directPatterns) {
            const m = text.match(pattern);
            if (m && m[1].trim()) return cleanName(m[1]);
        }
        const generic = /\b(?:to|from|at)\s+([A-Za-z][A-Za-z0-9&'.\- ]{1,40}?)(?=\s+on\s|\s+ref|\s+for\s|\s+\d|[.,;]|$)/gi;
        let m;
        while ((m = generic.exec(text)) !== null) {
            if (!NAME_STOPWORDS.test(m[1].trim())) return cleanName(m[1]);
        }
        return type === 'income' ? 'Incoming payment' : 'Payment';
    }

    function parseMessage(message, today) {
        const text = message.replace(/\b(AM|PM)(?=[A-Z])/g, '$1 ').replace(/\s+/g, ' ').trim();
        if (!text || FAILED_PATTERN.test(text)) return null;
        const amount = extractAmount(text);
        const type = detectType(text);
        if (amount === null || type === null) return null;
        const name = extractCounterparty(text, type);
        const date = extractDate(text);
        return {
            name,
            amount,
            type,
            category: detectCategory(name + ' ' + text, type),
            date: date || today,
            dateFound: Boolean(date),
            ref: extractReference(text)
        };
    }

    function splitMessages(text) {
        const messages = [];
        text.replace(/\r\n?/g, '\n').split(/\n\s*\n/).forEach(block => {
            block.split(/(?=\b(?=[A-Z]*\d)[A-Z0-9]{10}\s+[Cc]onfirmed)/).forEach(part => {
                const lines = part.split('\n').map(l => l.trim()).filter(Boolean);
                if (!lines.length) return;
                const transactionLines = lines.filter(l => extractAmount(l) !== null && detectType(l) !== null);
                if (lines.length > 1 && transactionLines.length > 1) messages.push(...lines);
                else messages.push(lines.join(' '));
            });
        });
        return messages;
    }

    function parseTransactionText(text, options = {}) {
        const today = options.today || localToday();
        const items = [];
        let skipped = 0;
        splitMessages(text).forEach(message => {
            const parsed = parseMessage(message, today);
            if (parsed) items.push(parsed);
            else skipped++;
        });
        return { items, skipped };
    }

    function isDuplicateTransaction(item, existing) {
        return existing.some(t =>
            (item.ref && t.ref === item.ref) ||
            (t.date === item.date && t.type === item.type && Math.abs(t.amount - item.amount) < 0.005 &&
                t.name.toLowerCase() === item.name.toLowerCase())
        );
    }

    function localToday() {
        const d = new Date();
        return toDateString(d.getFullYear(), d.getMonth() + 1, d.getDate());
    }

    root.FreedomFiParser = {
        parseTransactionText,
        parseMessage,
        detectCategory,
        isDuplicateTransaction,
        toDateString,
        localToday
    };
})(typeof globalThis !== 'undefined' ? globalThis : window);
