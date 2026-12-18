import { displayName } from './names.mjs';

// Every piece of farming advice comes from this fixed table (based on IMD's cold-wave advisory).
// The bot only chooses which lines apply. It never writes advice of its own.

export const CROPS = {
  potato: { hi: 'आलू', sensitive: true },
  mustard: { hi: 'सरसों', sensitive: true },
  chana: { hi: 'चना', sensitive: true },
  nursery: { hi: 'सब्ज़ी की नर्सरी', sensitive: true },
  wheat: { hi: 'गेहूँ', sensitive: false },
};

export const ADVICE = {
  IRRIGATE: 'सूरज ढलने से पहले खेत में हल्की सिंचाई कर दें।',
  COVER: 'नर्सरी और छोटे पौधों को पुआल, पॉलिथीन या बोरी से ढक दें।',
  WATCH: 'आज शाम खेत पर नज़र रखें। नर्सरी हो तो ढक कर रखें।',
};

export const CROP_ACTIONS = {
  potato: ['IRRIGATE'],
  mustard: ['IRRIGATE'],
  chana: ['IRRIGATE'],
  nursery: ['COVER', 'IRRIGATE'],
};

const SOURCE = 'सलाह का स्रोत: भारत मौसम विज्ञान विभाग (IMD)';

export function hourLabelHi(hour) {
  const h12 = hour % 12 || 12;
  const part = hour >= 4 && hour < 12 ? 'सुबह' : 'रात';
  return `${part} ${h12} बजे`;
}

const fmtTemp = (t) => `${Math.round(t * 10) / 10}°C`;

export function highAlertText(farmer, a) {
  const crop = CROPS[farmer.crop]?.hi ?? 'फ़सल';
  const actions = (CROP_ACTIONS[farmer.crop] ?? ['IRRIGATE']).map((k) => `✅ ${ADVICE[k]}`);
  return [
    `⚠️ ${displayName(farmer)} जी, आज रात आपके ${crop} के खेत में पाला पड़ने का खतरा है।`,
    `${hourLabelHi(a.coldestHour)} के आसपास तापमान ${fmtTemp(a.minTemp)} तक गिर सकता है।`,
    '',
    ...actions,
    '',
    SOURCE,
  ].join('\n');
}

export function reminderText(farmer, a) {
  return [
    `🔔 ${displayName(farmer)} जी, याद दिला रहे हैं: आज रात पाले का खतरा अब भी बना हुआ है (${hourLabelHi(a.coldestHour)}, ${fmtTemp(a.minTemp)})।`,
    `✅ ${ADVICE.COVER}`,
  ].join('\n');
}

export function mediumText(farmer, a) {
  return [
    `🟠 ${displayName(farmer)} जी, आज रात ठंड बढ़ेगी। ${hourLabelHi(a.coldestHour)} के आसपास तापमान ${fmtTemp(a.minTemp)} तक जा सकता है।`,
    `पाले की हल्की संभावना है। ${ADVICE.WATCH}`,
  ].join('\n');
}

export function lowText(a) {
  return `🟢 आज रात पाले का खतरा नहीं दिख रहा। सबसे कम तापमान लगभग ${fmtTemp(a.minTemp)} (${hourLabelHi(a.coldestHour)})। खतरा हुआ तो हम शाम 4 बजे बता देंगे।`;
}

export function tonightText(farmer, a) {
  if (a.level === 'HIGH') return highAlertText(farmer, a);
  if (a.level === 'MEDIUM') return mediumText(farmer, a);
  if (a.level === 'LOW') return lowText(a);
  return 'माफ़ कीजिए, अभी मौसम की जानकारी नहीं मिल पाई। थोड़ी देर बाद /aaj भेजें।';
}

export const TEXT = {
  welcomeBack: (name, place, cropKey) => [
    `नमस्ते ${name} जी! 🙏 आपका ${CROPS[cropKey]?.hi ?? ''} का खेत (${place}) पहले से दर्ज है।`,
    'जिस रात पाले का खतरा होगा, शाम 4 बजे मैं बता दूँगी।',
    '',
  ].join('\n'),
  welcome: (name) => [
    `नमस्ते ${name} जी! 🙏 मैं पाला हूँ।`,
    'जिस रात आपके खेत में पाला पड़ने का खतरा होगा, उस दिन शाम 4 बजे मैं आपको बता दूँगी, और यह भी कि सूरज ढलने से पहले क्या करना है।',
    '',
    'शुरू करने के लिए खेत की जगह बताइए:',
    '📍 खेत में खड़े होकर नीचे वाला बटन दबाएँ, या',
    '✍️ अपने गाँव/कस्बे का नाम लिखें।',
  ].join('\n'),
  askCrop: (place) => `${place ? `📍 ${place}\n` : ''}खेत में कौन सी फ़सल है?`,
  placeNotFound: 'यह जगह नहीं मिली। 📍 बटन से लोकेशन भेजें, या पास के कस्बे/ज़िले का नाम लिखें।',
  registered: (name, cropKey) => {
    const crop = CROPS[cropKey];
    if (!crop.sensitive) {
      return `धन्यवाद ${name} जी! ${crop.hi} पर पाले का खतरा कम होता है, इसलिए हम ${crop.hi} के लिए अलर्ट नहीं भेजते। फ़सल बदलनी हो तो /fasal भेजें।`;
    }
    return `धन्यवाद ${name} जी! आपका ${crop.hi} का खेत दर्ज हो गया। ✅\nआज रात का हाल देख रही हूँ...`;
  },
  ackDone: 'बहुत बढ़िया! 👏 आपकी फ़सल अब ज़्यादा सुरक्षित है।',
  ackNo: 'कोई बात नहीं। रात में नर्सरी/छोटे पौधों को ढक दें तो भी काफ़ी बचाव होगा।',
  youSaid: (t) => `🎙️ आपने कहा: "${t}"`,
  didntHear: 'माफ़ कीजिए, आवाज़ साफ़ सुनाई नहीं दी। एक बार फिर से बोलिए।',
  voiceTooLong: 'कृपया एक मिनट से छोटा संदेश भेजें।',
  dailyLimit: 'आज के लिए सवालों की सीमा पूरी हो गई। कल फिर पूछिए। पाले का अलर्ट हमेशा की तरह आता रहेगा।',
  agentError: 'माफ़ कीजिए, अभी जवाब नहीं दे पाई। थोड़ी देर बाद फिर पूछिए।',
  help: [
    'आप ये भेज सकते हैं:',
    '/aaj - आज रात पाले का हाल',
    '/fasal - फ़सल बदलें',
    '/jagah - खेत की जगह बदलें',
  ].join('\n'),
};

// ---------- Spoken Hindi (for Amazon Polly) ----------
// Numbers are written as Hindi words so the voice never reads them out in English.
const NUM_HI = ['शून्य', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ', 'दस',
  'ग्यारह', 'बारह', 'तेरह', 'चौदह', 'पंद्रह', 'सोलह', 'सत्रह', 'अठारह', 'उन्नीस', 'बीस',
  'इक्कीस', 'बाईस', 'तेईस', 'चौबीस', 'पच्चीस', 'छब्बीस', 'सत्ताईस', 'अट्ठाईस', 'उनतीस', 'तीस',
  'इकतीस', 'बत्तीस', 'तैंतीस', 'चौंतीस', 'पैंतीस', 'छत्तीस', 'सैंतीस', 'अड़तीस', 'उनतालीस', 'चालीस'];

export const numHi = (n) => NUM_HI[Math.abs(Math.round(n))] ?? String(Math.round(n));

export function spokenTemp(t) {
  const n = Math.round(t);
  if (n < 0) return `शून्य से ${numHi(-n)} डिग्री नीचे`;
  return `${numHi(n)} डिग्री`;
}

export function spokenHour(hour) {
  const h12 = hour % 12 || 12;
  const part = hour >= 4 && hour < 12 ? 'सुबह' : 'रात';
  return `${part} ${numHi(h12)} बजे`;
}

// Same for every farmer with the same crop, hour and temperature, so the audio can be cached.
export function spokenHighAlert(cropKey, a) {
  const crop = CROPS[cropKey]?.hi ?? 'फ़सल';
  const actions = (CROP_ACTIONS[cropKey] ?? ['IRRIGATE']).map((k) => ADVICE[k]);
  return [
    `नमस्ते। आज रात आपके ${crop} के खेत में पाला पड़ने का खतरा है।`,
    `${spokenHour(a.coldestHour)} के आसपास तापमान ${spokenTemp(a.minTemp)} तक गिर सकता है।`,
    ...actions,
  ].join(' ');
}

export const alertAudioKey = (cropKey, a) =>
  `alert|v1|${cropKey}|${a.coldestHour}|${Math.round(a.minTemp)}`;

// Removes things a voice should not read: emojis, markdown, symbols.
export function cleanForSpeech(text) {
  return text
    .replace(/°\s*C/g, ' डिग्री')
    .replace(/[*_#`>|~]/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function adviceFor(cropKey, level) {
  if (level === 'HIGH') return (CROP_ACTIONS[cropKey] ?? ['IRRIGATE']).map((k) => ADVICE[k]);
  if (level === 'MEDIUM') return [ADVICE.WATCH];
  return [];
}

// Fixed, grammar-checked replies after the farmer reports what they did.
// The agent says these word for word instead of writing its own thank-you.
export const ACTION_REPLY = {
  irrigated: 'आपने खेत में सिंचाई कर दी है, यह बहुत अच्छा किया। मैंने यह दर्ज कर लिया है।',
  covered: 'आपने पौधों को ढक दिया है, यह बहुत अच्छा किया। मैंने यह दर्ज कर लिया है।',
  could_not: 'कोई बात नहीं। रात में नर्सरी और छोटे पौधों को पुआल या बोरी से ढक दें, इससे भी काफ़ी बचाव होगा।',
};
