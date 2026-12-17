// Every piece of farming advice comes from this fixed table (based on IMD's cold-wave advisory).
// The bot only chooses which lines apply. It never writes advice of its own.

export const CROPS = {
  potato: { hi: 'आलू', sensitive: true },
  mustard: { hi: 'सरसों', sensitive: true },
  chana: { hi: 'चना', sensitive: true },
  nursery: { hi: 'सब्ज़ी की नर्सरी', sensitive: true },
  wheat: { hi: 'गेहूँ', sensitive: false },
};

const ADVICE = {
  IRRIGATE: 'सूरज ढलने से पहले खेत में हल्की सिंचाई कर दें।',
  COVER: 'नर्सरी और छोटे पौधों को पुआल, पॉलिथीन या बोरी से ढक दें।',
  WATCH: 'आज शाम खेत पर नज़र रखें। नर्सरी हो तो ढक कर रखें।',
};

const CROP_ACTIONS = {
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
    `⚠️ ${farmer.name} जी, आज रात आपके ${crop} के खेत में पाला पड़ने का खतरा है।`,
    `${hourLabelHi(a.coldestHour)} के आसपास तापमान ${fmtTemp(a.minTemp)} तक गिर सकता है।`,
    '',
    ...actions,
    '',
    SOURCE,
  ].join('\n');
}

export function reminderText(farmer, a) {
  return [
    `🔔 ${farmer.name} जी, याद दिला रहे हैं: आज रात पाले का खतरा अब भी बना हुआ है (${hourLabelHi(a.coldestHour)}, ${fmtTemp(a.minTemp)})।`,
    `✅ ${ADVICE.COVER}`,
  ].join('\n');
}

export function mediumText(farmer, a) {
  return [
    `🟠 ${farmer.name} जी, आज रात ठंड बढ़ेगी। ${hourLabelHi(a.coldestHour)} के आसपास तापमान ${fmtTemp(a.minTemp)} तक जा सकता है।`,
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
  welcome: (name) => [
    `नमस्ते ${name} जी! 🙏 मैं पाला हूँ।`,
    'जिस रात आपके खेत में पाला पड़ने का खतरा होगा, उस दिन शाम 4 बजे मैं आपको बता दूँगा, और यह भी कि सूरज ढलने से पहले क्या करना है।',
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
    return `धन्यवाद ${name} जी! आपका ${crop.hi} का खेत दर्ज हो गया। ✅\nआज रात का हाल देख रहा हूँ...`;
  },
  ackDone: 'बहुत बढ़िया! 👏 आपकी फ़सल अब ज़्यादा सुरक्षित है।',
  ackNo: 'कोई बात नहीं। रात में नर्सरी/छोटे पौधों को ढक दें तो भी काफ़ी बचाव होगा।',
  help: [
    'आप ये भेज सकते हैं:',
    '/aaj - आज रात पाले का हाल',
    '/fasal - फ़सल बदलें',
    '/jagah - खेत की जगह बदलें',
  ].join('\n'),
};
