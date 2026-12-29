export type WhatsappLang = 'en' | 'hi';

export interface PollOptionSpec {
  id: string;
  label: string;
  extra?: string;
}

export interface PollPromptSpec {
  name: string;
  options: PollOptionSpec[];
}

export function normalizeLang(raw: string | null | undefined): WhatsappLang | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower === 'hi' || lower.startsWith('hi-') || lower.startsWith('hi_')) return 'hi';
  if (lower === 'en' || lower.startsWith('en-') || lower.startsWith('en_')) return 'en';
  return null;
}

export function formatWhatsappDate(isoDate: string, lang: WhatsappLang): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(d);
}

export function formatWhatsappTime(isoInstant: string, timezone: string, lang: WhatsappLang): string {
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(isoInstant));
}

export function formatWhatsappDateTime(instant: Date, timezone: string, lang: WhatsappLang): string {
  return new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(instant);
}

export function statusLabel(status: string, lang: WhatsappLang): string {
  if (lang === 'hi') {
    switch (status) {
      case 'PENDING_APPROVAL':
        return 'स्वीकृति लंबित';
      case 'CONFIRMED':
        return 'कन्फर्म';
      case 'RESCHEDULE_REQUESTED':
        return 'रिशेड्यूल लंबित';
      case 'CANCELLED':
        return 'रद्द';
      case 'REJECTED':
        return 'अस्वीकृत';
      default:
        return status;
    }
  }
  switch (status) {
    case 'PENDING_APPROVAL':
      return 'Pending approval';
    case 'CONFIRMED':
      return 'Confirmed';
    case 'RESCHEDULE_REQUESTED':
      return 'Reschedule requested';
    case 'CANCELLED':
      return 'Cancelled';
    case 'REJECTED':
      return 'Rejected';
    default:
      return status;
  }
}

export function clipPollLabel(label: string, maxLen = 100): string {
  return label.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function buildLanguagePrompt(clinicName: string, prefix?: string): { text: string; poll: PollPromptSpec } {
  const title = `Welcome to ${clinicName}! Please select your preferred language. / कृपया अपनी पसंदीदा भाषा चुनें।`;
  const text = `${prefix ? `${prefix}\n\n` : ''}${title}\n\n1. English\n2. हिंदी\n\nReply 1 for English or 2 for हिंदी.`;
  return {
    text,
    poll: {
      name: `${clinicName} — Select language / भाषा चुनें`.slice(0, 255),
      options: [
        { id: 'lang:en', label: 'English' },
        { id: 'lang:hi', label: 'हिंदी' },
      ],
    },
  };
}

export function buildMainMenu(clinicName: string, lang: WhatsappLang, prefix?: string): { text: string; poll: PollPromptSpec } {
  const options: PollOptionSpec[] = lang === 'hi'
    ? [
        { id: 'menu:book', label: 'अपॉइंटमेंट बुक करें' },
        { id: 'menu:appointments', label: 'मेरी अपॉइंटमेंट' },
        { id: 'menu:reschedule', label: 'समय बदलें (Reschedule)' },
        { id: 'menu:cancel', label: 'अपॉइंटमेंट रद्द करें' },
        { id: 'menu:reception', label: 'रिसेप्शनिस्ट से बात करें' },
        { id: 'menu:language', label: 'भाषा बदलें / Language' },
      ]
    : [
        { id: 'menu:book', label: 'Book Appointment' },
        { id: 'menu:appointments', label: 'My Appointments' },
        { id: 'menu:reschedule', label: 'Reschedule' },
        { id: 'menu:cancel', label: 'Cancel Appointment' },
        { id: 'menu:reception', label: 'Talk to Receptionist' },
        { id: 'menu:language', label: 'Change Language / भाषा' },
      ];
  const heading = lang === 'hi'
    ? `${clinicName} में आपका स्वागत है! आज हम आपकी कैसे मदद कर सकते हैं?`
    : `Welcome to ${clinicName}! How can we help you today?`;
  const footer = lang === 'hi'
    ? 'विकल्प चुनने के लिए संख्या लिखें। मैसेज बंद करने के लिए STOP लिखें।'
    : 'Reply with a number to choose an option, or STOP to opt out.';
  const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
  return {
    text: `${prefix ? `${prefix}\n\n` : ''}${heading}\n${list}\n\n${footer}`,
    poll: { name: heading.slice(0, 255), options },
  };
}

export function buildListPrompt(
  heading: string,
  options: PollOptionSpec[],
  lang: WhatsappLang,
): { text: string; poll: PollPromptSpec | undefined } {
  const cancelHint = lang === 'hi' ? 'रद्द करने के लिए 0 लिखें।' : 'Reply 0 to cancel.';
  const list = options.map((o, i) => `${i + 1}. ${o.label}`).join('\n');
  return {
    text: `${heading}\n${list}\n\n${cancelHint}`,
    poll: options.length >= 2
      ? {
          name: heading.slice(0, 255),
          options: options.slice(0, 12).map((o) => ({ ...o, label: clipPollLabel(o.label) })),
        }
      : undefined,
  };
}

export const COPY = {
  invalidChoice: (lang: WhatsappLang, listText: string) =>
    lang === 'hi'
      ? `कृपया सही विकल्प संख्या चुनें:\n${listText}\n\nरद्द करने के लिए 0 लिखें।`
      : `Please reply with a valid option number:\n${listText}\n\nReply 0 to cancel.`,
  sessionExpired: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका पिछला बुकिंग सत्र समाप्त हो गया है। आइए नए सिरे से शुरू करें।'
      : 'Your previous booking session expired. Let us start fresh.',
  stalePoll: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'यह पुराना विकल्प है। कृपया नीचे दिए गए नवीनतम विकल्प चुनें।'
      : 'That option has expired. Please use the latest menu below.',
  flowCancelled: (lang: WhatsappLang) =>
    lang === 'hi' ? 'अनुरोध रद्द कर दिया गया है।' : 'Booking request cleared.',
  languageSaved: (lang: WhatsappLang) =>
    lang === 'hi' ? 'भाषा हिंदी में सेट कर दी गई है।' : 'Your preferred language is set to English.',
  askName: (lang: WhatsappLang, slotLabel: string, dateLabel: string, doctorName: string) =>
    lang === 'hi'
      ? `${doctorName} के साथ ${dateLabel} को ${slotLabel} बजे का समय चुना गया।\n\nकृपया मरीज़ का पूरा नाम लिखें (या रद्द करने के लिए 0 लिखें)।`
      : `Selected ${slotLabel} on ${dateLabel} with ${doctorName}.\n\nPlease enter the patient's full name (or reply 0 to cancel).`,
  invalidName: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'कृपया सही पूरा नाम लिखें (कम से कम 2 अक्षर), या रद्द करने के लिए 0 लिखें।'
      : 'Please enter a valid full name (at least 2 characters, letters only), or reply 0 to cancel.',
  noBranches: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `${clinicName} में अभी कोई सक्रिय ब्रांच बुकिंग के लिए उपलब्ध नहीं है। कृपया रिसेप्शन से संपर्क करें।`
      : `${clinicName} has no active branches open for booking right now. Please call reception.`,
  noDoctors: (lang: WhatsappLang, branchName: string) =>
    lang === 'hi'
      ? `${branchName} में अभी कोई डॉक्टर बुकिंग के लिए उपलब्ध नहीं है। कृपया रिसेप्शन से संपर्क करें।`
      : `No doctors are currently accepting bookings at ${branchName}. Please call reception.`,
  noDates: (lang: WhatsappLang, doctorName: string, branchName: string) =>
    lang === 'hi'
      ? `अगले दो हफ्तों में ${branchName} में ${doctorName} के लिए कोई खाली समय नहीं है। कृपया दूसरे डॉक्टर चुनें या रिसेप्शन से संपर्क करें।`
      : `${doctorName} has no open slots in the next two weeks at ${branchName}. Please try another doctor or call reception.`,
  noSlots: (lang: WhatsappLang, dateLabel: string, doctorName: string) =>
    lang === 'hi'
      ? `${dateLabel} को ${doctorName} के लिए कोई खाली स्लॉट नहीं बचा है। कृपया दूसरी तारीख चुनने के लिए BOOK लिखें।`
      : `No free slots remain on ${dateLabel} for ${doctorName}. Reply BOOK to choose another date.`,
  slotTaken: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'माफ़ कीजिए, यह समय अभी किसी और ने बुक कर लिया है। कृपया दूसरा समय चुनें:'
      : 'Sorry, that slot was just taken. Please pick another time:',
  calendarUnavailable: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस डॉक्टर के लिए ऑनलाइन बुकिंग अस्थायी रूप से रुकी है। कृपया दूसरी तारीख चुनें या रिसेप्शन से संपर्क करें।'
      : 'Online booking is temporarily paused for this doctor. Please choose another date or call reception.',
  noAppointments: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `${clinicName} में इस नंबर से कोई आगामी अपॉइंटमेंट नहीं मिली। नई अपॉइंटमेंट के लिए MENU या BOOK लिखें।`
      : `You have no upcoming appointments at ${clinicName}. Reply MENU or BOOK to schedule one.`,
  noAppointmentsConsentPaused: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपके नंबर के लिए अपॉइंटमेंट संदेश अभी बंद हैं। दोबारा शुरू करने के लिए START लिखें या ${clinicName} को कॉल करें।`
      : `Appointment messages are currently paused for your number. Reply START to opt back in, or call ${clinicName}.`,
  handedOver: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `हमने आपका संदेश ${clinicName} के रिसेप्शन डेस्क को भेज दिया है। हमारे स्टाफ सदस्य जल्द ही आपसे यहीं बात करेंगे।\n\nस्वचालित बुकिंग वापस चालू करने के लिए BOOK लिखें।`
      : `We have connected you to ${clinicName}'s reception desk. A staff member will reply here shortly.\n\nReply BOOK anytime if you would like to restart automated booking.`,
  privacyNoticePending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? '\nनोट: क्लिनिक द्वारा गोपनीयता सूचना (Privacy Notice) प्रकाशित न होने के कारण स्वचालित व्हाट्सएप रिमाइंडर अभी रुके हैं।'
      : '\nNote: Automated WhatsApp reminders are paused until the clinic publishes its privacy notice.',
  bookedPending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका अपॉइंटमेंट अनुरोध सबमिट हो गया है और क्लिनिक की स्वीकृति की प्रतीक्षा में है। कन्फर्म होते ही हम आपको यहाँ सूचित करेंगे।'
      : 'Your appointment request has been submitted and is *pending doctor approval*. We will notify you here once it is decided.',
  bookedConfirmed: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट सफलतापूर्वक बुक और कन्फर्म हो गई है!'
      : 'Your appointment has been successfully booked and confirmed!',
  rescheduledDirect: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट का समय सफलतापूर्वक बदल दिया गया है।'
      : 'Your appointment has been successfully rescheduled.',
  rescheduledPending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका समय बदलने का अनुरोध क्लिनिक की स्वीकृति के लिए भेज दिया गया है।'
      : 'Your reschedule request has been submitted and is awaiting clinic approval.',
  cancelledDone: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट रद्द कर दी गई है और कोई भी लंबित रिमाइंडर बंद कर दिया गया है।'
      : 'Your appointment has been cancelled and any pending reminders have been stopped.',
  cancelCutoffPassed: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'अपॉइंटमेंट के समय से ठीक पहले इसे ऑनलाइन रद्द नहीं किया जा सकता। कृपया रिसेप्शन डेस्क पर कॉल करें।'
      : 'This appointment is too close to its start time to cancel here. Please call our reception desk.',
  rescheduleDisabled: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'क्लिनिक नीति के अनुसार ऑनलाइन समय बदलना उपलब्ध नहीं है। कृपया रिसेप्शन डेस्क पर कॉल करें।'
      : 'Rescheduling is disabled by clinic policy. Please call our reception desk.',
  maxReschedules: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस अपॉइंटमेंट को अधिकतम बार रिशेड्यूल किया जा चुका है। कृपया रिसेप्शन से संपर्क करें।'
      : 'This appointment has reached the maximum number of reschedules. Please call reception.',
  invalidPhone: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस व्हाट्सएप संदेश से सही फोन नंबर सत्यापित नहीं हो सका। कृपया रिसेप्शन को कॉल करें।'
      : 'We could not verify a valid phone number for this WhatsApp message. Please call reception to book.',
  incompleteReset: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका बुकिंग विवरण अधूरा था। कृपया दोबारा शुरू करें।'
      : 'Your booking details were incomplete. Please start again.',
  optOutHint: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'अपॉइंटमेंट संदेश बंद करने के लिए कृपया STOP लिखें।'
      : 'To opt out of appointment messages, please reply STOP.',
  optInOk: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आप फिर से व्हाट्सएप अपॉइंटमेंट संदेशों के लिए जुड़ गए हैं।'
      : 'You are opted back in to WhatsApp appointment messages.',
  optInPendingNotice: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'मैसेज रोक हटा दी गई है, लेकिन क्लिनिक की गोपनीयता सूचना प्रकाशित होने तक स्वचालित रिमाइंडर रुके रहेंगे।'
      : 'Messaging suppressions were cleared. Automated reminders remain paused until the clinic publishes its privacy notice.',
  optOutConfirmed: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपको ${clinicName} के अपॉइंटमेंट संदेशों से हटा दिया गया है। वापस जुड़ने के लिए कभी भी START लिखें।`
      : `You have been opted out of appointment messages from ${clinicName}. Reply START anytime to opt back in.`,
} as const;
