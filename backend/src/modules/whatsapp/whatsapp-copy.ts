import {
  formatInteractiveFallbackText,
  type InteractiveOptionSpec,
  type InteractivePromptSpec,
} from './providers/whatsapp-provider.interface.js';

export type WhatsappLang = 'en' | 'hi';

export type { InteractiveOptionSpec, InteractivePromptSpec };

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
      case 'COMPLETED':
        return 'पूर्ण';
      case 'NO_SHOW':
        return 'अनुपस्थित';
      case 'EXPIRED':
        return 'समय समाप्त';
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
    case 'COMPLETED':
      return 'Completed';
    case 'NO_SHOW':
      return 'No-show';
    case 'EXPIRED':
      return 'Expired';
    default:
      return status;
  }
}

export function clipLabel(label: string, maxLen = 100): string {
  return label.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

export function buildLanguagePrompt(
  clinicName: string,
  prefix?: string,
): { text: string; interactive: InteractivePromptSpec } {
  const options: InteractiveOptionSpec[] = [
    { id: 'lang:en', title: 'English' },
    { id: 'lang:hi', title: 'हिंदी' },
  ];
  const body = `${prefix ? `${prefix}\n\n` : ''}Welcome to ${clinicName}! Which language would you prefer?\n\nनमस्ते! ${clinicName} में आपका स्वागत है। आप किस भाषा में बात करना चाहेंगे?`;
  const interactive: InteractivePromptSpec = {
    kind: 'buttons',
    body,
    footer: 'Reply 1 for English or 2 for हिंदी.',
    options,
  };
  return { text: formatInteractiveFallbackText(interactive), interactive };
}

export function buildMainMenu(
  clinicName: string,
  lang: WhatsappLang,
  prefix?: string,
): { text: string; interactive: InteractivePromptSpec } {
  const options: InteractiveOptionSpec[] = lang === 'hi'
    ? [
        { id: 'menu:book', title: 'अपॉइंटमेंट बुक करें' },
        { id: 'menu:appointments', title: 'मेरी अपॉइंटमेंट' },
        { id: 'menu:reschedule', title: 'समय बदलें' },
        { id: 'menu:cancel', title: 'अपॉइंटमेंट रद्द करें' },
        { id: 'menu:reception', title: 'रिसेप्शन से बात करें' },
        { id: 'menu:language', title: 'भाषा बदलें' },
        { id: 'menu:info', title: 'क्लिनिक और डॉक्टर की जानकारी' },
        { id: 'menu:rebook', title: 'दोबारा बुक करें' },
      ]
    : [
        { id: 'menu:book', title: 'Book Appointment' },
        { id: 'menu:appointments', title: 'My Appointments' },
        { id: 'menu:reschedule', title: 'Reschedule' },
        { id: 'menu:cancel', title: 'Cancel Appointment' },
        { id: 'menu:reception', title: 'Talk to Reception' },
        { id: 'menu:language', title: 'Change Language' },
        { id: 'menu:info', title: 'Clinic & Doctor Information' },
        { id: 'menu:rebook', title: 'Book Again' },
      ];
  const heading = lang === 'hi'
    ? `नमस्ते! ${clinicName} में आपका स्वागत है। आज हम आपकी कैसे मदद कर सकते हैं?`
    : `Welcome to ${clinicName}! How can we help you today?`;
  const footer = lang === 'hi'
    ? 'विकल्प चुनने के लिए संख्या लिखें। संदेश बंद करने के लिए STOP लिखें।'
    : 'Reply with a number to choose an option, or STOP to opt out.';
  const interactive: InteractivePromptSpec = {
    kind: 'list',
    body: `${prefix ? `${prefix}\n\n` : ''}${heading}`,
    footer,
    buttonLabel: lang === 'hi' ? 'विकल्प चुनें' : 'Choose option',
    options,
  };
  return { text: formatInteractiveFallbackText(interactive), interactive };
}

export function buildInteractivePrompt(
  heading: string,
  options: InteractiveOptionSpec[],
  lang: WhatsappLang,
  opts?: {
    preferButtons?: boolean;
    buttonLabel?: string;
    footer?: string;
    prefix?: string;
    page?: number;
    totalPages?: number;
  },
): { text: string; interactive: InteractivePromptSpec } {
  const cleanedOptions = options.map((o) => ({
    ...o,
    title: clipLabel(o.title, 100),
    ...(o.description ? { description: clipLabel(o.description, 120) } : {}),
  }));
  const kind: InteractivePromptSpec['kind'] = opts?.preferButtons && cleanedOptions.length >= 1 && cleanedOptions.length <= 3
    ? 'buttons'
    : 'list';
  const pageNote = opts?.totalPages && opts.totalPages > 1
    ? (lang === 'hi'
      ? ` (पृष्ठ ${(opts.page ?? 0) + 1}/${opts.totalPages})`
      : ` (Page ${(opts.page ?? 0) + 1}/${opts.totalPages})`)
    : '';
  const body = `${opts?.prefix ? `${opts.prefix}\n\n` : ''}${heading}${pageNote}`;
  const footer = opts?.footer ?? (lang === 'hi'
    ? 'मेनू पर लौटने के लिए 0 लिखें।'
    : 'Reply 0 for main menu.');
  const interactive: InteractivePromptSpec = {
    kind,
    body,
    footer,
    ...(kind === 'list' ? { buttonLabel: opts?.buttonLabel ?? (lang === 'hi' ? 'विकल्प चुनें' : 'Select') } : {}),
    options: cleanedOptions,
  };
  return { text: formatInteractiveFallbackText(interactive), interactive };
}

export function paginateOptions(
  all: InteractiveOptionSpec[],
  requestedPage: number,
  pageSize: number,
  lang: WhatsappLang,
): { page: number; totalPages: number; items: InteractiveOptionSpec[] } {
  const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
  const page = Math.max(0, Math.min(requestedPage, totalPages - 1));
  const slice = all.slice(page * pageSize, (page + 1) * pageSize);
  const items = [...slice];
  if (page > 0) {
    items.push({
      id: 'page:prev',
      title: lang === 'hi' ? 'पिछले विकल्प' : 'Previous options',
    });
  }
  if (page < totalPages - 1) {
    items.push({
      id: 'page:next',
      title: lang === 'hi' ? 'और विकल्प देखें' : 'Next options',
    });
  }
  return { page, totalPages, items };
}

export function relationshipLabel(relationship: string | null | undefined, lang: WhatsappLang): string {
  switch (relationship) {
    case 'SELF':
      return lang === 'hi' ? 'स्वयं' : 'Self';
    case 'FATHER':
      return lang === 'hi' ? 'पिता' : 'Father';
    case 'MOTHER':
      return lang === 'hi' ? 'माता' : 'Mother';
    case 'SPOUSE':
      return lang === 'hi' ? 'पति/पत्नी' : 'Spouse';
    case 'CHILD':
      return lang === 'hi' ? 'बच्चा' : 'Child';
    case 'OTHER':
      return lang === 'hi' ? 'अन्य' : 'Other';
    default:
      return '';
  }
}

export function buildWhatsappContactLink(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const trimmed = phone.trim();
  if (!/^\+[1-9]\d{7,14}$/.test(trimmed)) return null;
  return `https://wa.me/${trimmed.slice(1)}`;
}

export function formatContactLine(phones: string[], lang: WhatsappLang): string {
  if (phones.length === 0) {
    return lang === 'hi'
      ? 'कृपया क्लिनिक के उपलब्ध माध्यम से रिसेप्शन से संपर्क करें।'
      : 'Please contact reception through the clinic\'s available channel.';
  }
  const waLink = buildWhatsappContactLink(phones[0]);
  const base = lang === 'hi'
    ? `अधिक जानकारी के लिए कृपया रिसेप्शन से संपर्क करें: ${phones.join(' / ')}`
    : `For assistance, please contact reception: ${phones.join(' / ')}`;
  return waLink ? `${base}\nWhatsApp: ${waLink}` : base;
}

export const COPY = {
  invalidChoice: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'कृपया नीचे दिए गए विकल्पों में से एक सही संख्या चुनें।'
      : 'Please select a valid option number from the list below.',
  sessionExpired: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका पिछला बुकिंग सत्र समाप्त हो गया है। आइए नए सिरे से शुरू करें।'
      : 'Your previous booking session expired. Let us start fresh.',
  staleMenu: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'यह पुराना विकल्प है। कृपया नीचे दिए गए नए मेनू का उपयोग करें।'
      : 'That previous menu has expired. Please choose from the latest options below.',
  flowCancelled: (lang: WhatsappLang) =>
    lang === 'hi' ? 'अनुरोध रद्द कर दिया गया है।' : 'Request cleared.',
  languageSaved: (lang: WhatsappLang) =>
    lang === 'hi' ? 'भाषा हिंदी में सेट कर दी गई है।' : 'Your preferred language is set to English.',
  askName: (lang: WhatsappLang, slotLabel: string, dateLabel: string, doctorName: string) =>
    lang === 'hi'
      ? `${doctorName} के साथ ${dateLabel} को ${slotLabel} बजे का समय चुना गया।\n\nकृपया मरीज़ का पूरा नाम लिखें (या रद्द करने के लिए 0 लिखें)।`
      : `Selected ${slotLabel} on ${dateLabel} with ${doctorName}.\n\nPlease enter the patient's full name (or reply 0 to cancel).`,
  invalidName: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'कृपया सही पूरा नाम लिखें (कम से कम 2 अक्षर), या रद्द करने के लिए 0 लिखें।'
      : 'Please enter a valid full name (at least 2 characters, not numbers only), or reply 0 to cancel.',
  askCancelReason: (lang: WhatsappLang, appointmentNumber: string) =>
    lang === 'hi'
      ? `अपॉइंटमेंट ${appointmentNumber} रद्द करने का कारण लिखें (या मेनू पर लौटने के लिए 0 लिखें):`
      : `Please enter the reason for cancelling appointment ${appointmentNumber} (or reply 0 to go back):`,
  invalidCancelReason: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'कृपया रद्द करने का छोटा कारण लिखें (कम से कम 3 अक्षर), या वापस जाने के लिए 0 लिखें।'
      : 'Please enter a brief cancellation reason (at least 3 characters), or reply 0 to go back.',
  noBranches: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `${clinicName} में अभी कोई सक्रिय ब्रांच बुकिंग के लिए उपलब्ध नहीं है। कृपया रिसेप्शन से संपर्क करें।`
      : `${clinicName} has no active branches open for booking right now. Please contact reception.`,
  noDoctors: (lang: WhatsappLang, branchName: string) =>
    lang === 'hi'
      ? `${branchName} में अभी कोई डॉक्टर बुकिंग के लिए उपलब्ध नहीं है। कृपया रिसेप्शन से संपर्क करें।`
      : `No doctors are currently available for booking at ${branchName}. Please contact reception.`,
  noDates: (lang: WhatsappLang, doctorName: string, branchName: string) =>
    lang === 'hi'
      ? `अगले दो हफ्तों में ${branchName} में ${doctorName} के लिए कोई खाली समय नहीं है। कृपया दूसरे डॉक्टर चुनें या रिसेप्शन से संपर्क करें।`
      : `${doctorName} has no open dates in the next two weeks at ${branchName}. Please try another doctor or contact reception.`,
  noSlots: (lang: WhatsappLang, dateLabel: string, doctorName: string) =>
    lang === 'hi'
      ? `${dateLabel} को ${doctorName} के लिए कोई खाली स्लॉट नहीं बचा है। कृपया दूसरी तारीख चुनने के लिए BOOK लिखें।`
      : `No free slots remain on ${dateLabel} for ${doctorName}. Reply BOOK to choose another date.`,
  slotTaken: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'माफ़ कीजिए, यह समय अभी किसी और ने बुक कर लिया है। कृपया दूसरा समय चुनें:'
      : 'Sorry, that time slot was just taken. Please pick another time:',
  bookingFailed: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'माफ़ कीजिए, तकनीकी समस्या के कारण अपॉइंटमेंट बुक नहीं हो सकी। कृपया कुछ देर बाद दोबारा प्रयास करें या रिसेप्शन से संपर्क करें।'
      : 'Sorry, we could not complete your booking due to a temporary issue. No appointment was created. Please try again shortly or contact reception.',
  calendarUnavailable: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस डॉक्टर के लिए ऑनलाइन बुकिंग अस्थायी रूप से रुकी है। कृपया दूसरी तारीख चुनें या रिसेप्शन से संपर्क करें।'
      : 'Online booking is temporarily paused for this doctor. Please choose another date or contact reception.',
  noAppointments: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `${clinicName} में इस नंबर से कोई आगामी अपॉइंटमेंट नहीं मिली। नई अपॉइंटमेंट के लिए MENU या BOOK लिखें।`
      : `You have no upcoming appointments at ${clinicName}. Reply MENU or BOOK to schedule one.`,
  noAppointmentsSuppressed: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपने पहले STOP लिखकर व्हाट्सएप संदेश बंद किए थे। दोबारा शुरू करने के लिए START लिखें या ${clinicName} को कॉल करें।`
      : `You previously opted out of WhatsApp messages (STOP). Reply START to resume, or contact ${clinicName}.`,
  noAppointmentsConsentPaused: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपके नंबर के लिए अपॉइंटमेंट संदेश अभी बंद हैं। दोबारा शुरू करने के लिए START लिखें या ${clinicName} को कॉल करें।`
      : `Appointment messages are currently paused for your number. Reply START to opt back in, or contact ${clinicName}.`,
  handedOver: (lang: WhatsappLang, clinicName: string, contactPhones: string[]) => {
    const phoneLine = contactPhones.length > 0
      ? (lang === 'hi'
        ? `\n\nरिसेप्शन संपर्क: ${contactPhones.join(' / ')}`
        : `\n\nReception contact: ${contactPhones.join(' / ')}`)
      : '';
    return lang === 'hi'
      ? `हमने आपका संदेश ${clinicName} के रिसेप्शन डेस्क को भेज दिया है। हमारे स्टाफ सदस्य जल्द ही आपसे यहीं बात करेंगे।${phoneLine}\n\nस्वचालित मेनू वापस खोलने के लिए MENU लिखें।`
      : `We have connected you to ${clinicName}'s reception desk. A staff member will reply here shortly.${phoneLine}\n\nReply MENU anytime to restart the automated menu.`;
  },
  privacyNoticePending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? '\nनोट: क्लिनिक द्वारा गोपनीयता सूचना (Privacy Notice) प्रकाशित न होने के कारण स्वचालित स्वीकृति अपडेट और व्हाट्सएप रिमाइंडर अभी रुके हैं। स्थिति देखने के लिए कभी भी 2 या MENU लिखें।'
      : '\nNote: Automated approval updates and WhatsApp reminders are paused until the clinic publishes its privacy notice. Reply 2 or MENU anytime to check status.',
  bookedPending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका अपॉइंटमेंट अनुरोध सबमिट हो गया है और क्लिनिक की स्वीकृति की प्रतीक्षा में है।'
      : 'Your appointment request has been submitted and is awaiting clinic approval.',
  bookedConfirmed: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट कन्फर्म हो गई है।'
      : 'Your appointment has been confirmed.',
  rescheduledDirect: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट का समय सफलतापूर्वक बदल दिया गया है।'
      : 'Your appointment has been rescheduled.',
  rescheduledPending: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका समय बदलने का अनुरोध क्लिनिक की स्वीकृति के लिए भेज दिया गया है।'
      : 'Your reschedule request has been submitted and is awaiting clinic approval.',
  cancelledDone: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपकी अपॉइंटमेंट रद्द कर दी गई है और कोई भी लंबित रिमाइंडर बंद कर दिया गया है।'
      : 'Your appointment has been cancelled and any pending reminders have been stopped.',
  cannotCancelStatus: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'यह अपॉइंटमेंट अब रद्द नहीं की जा सकती। कृपया सहायता के लिए रिसेप्शन से संपर्क करें।'
      : 'This appointment can no longer be cancelled. Please contact reception for assistance.',
  cancelCutoffPassed: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'अपॉइंटमेंट के समय से ठीक पहले इसे ऑनलाइन रद्द नहीं किया जा सकता। कृपया रिसेप्शन डेस्क पर संपर्क करें।'
      : 'This appointment is too close to its start time to cancel here. Please contact our reception desk.',
  rescheduleDisabled: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'क्लिनिक नीति के अनुसार ऑनलाइन समय बदलना उपलब्ध नहीं है। कृपया रिसेप्शन डेस्क पर संपर्क करें।'
      : 'Rescheduling is disabled by clinic policy. Please contact our reception desk.',
  maxReschedules: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस अपॉइंटमेंट को अधिकतम बार रिशेड्यूल किया जा चुका है। कृपया रिसेप्शन से संपर्क करें।'
      : 'This appointment has reached the maximum number of reschedules. Please contact reception.',
  invalidPhone: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'इस व्हाट्सएप संदेश से सही फोन नंबर सत्यापित नहीं हो सका। कृपया रिसेप्शन को कॉल करें।'
      : 'We could not verify a valid phone number for this WhatsApp message. Please contact reception to book.',
  incompleteReset: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आपका बुकिंग विवरण अधूरा था। कृपया दोबारा शुरू करें।'
      : 'Your booking details were incomplete. Please start again.',
  optInOk: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'आप फिर से व्हाट्सएप अपॉइंटमेंट संदेशों के लिए जुड़ गए हैं।'
      : 'You are opted back in to WhatsApp appointment messages.',
  optInPendingNotice: (lang: WhatsappLang) =>
    lang === 'hi'
      ? 'मैसेज रोक हटा दी गई है, लेकिन क्लिनिक की गोपनीयता सूचना प्रकाशित होने तक स्वचालित स्वीकृति अपडेट और रिमाइंडर रुके रहेंगे।'
      : 'Messaging suppressions were cleared. Automated approval updates and reminders remain paused until the clinic publishes its privacy notice.',
  optInClearedPendingNotice: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपका STOP रोक हटा दिया गया है। अब आप कभी भी MENU या 2 लिखकर अपनी आगामी अपॉइंटमेंट देख सकते हैं।\n\nनोट: ${clinicName} द्वारा गोपनीयता सूचना (Privacy Notice) प्रकाशित किए जाने तक स्वचालित स्वीकृति अपडेट और रिमाइंडर रुके रहेंगे।`
      : `Your STOP opt-out has been removed. You can now reply MENU or 2 anytime to check or manage your upcoming appointments.\n\nNote: Automated approval updates and reminders remain paused until ${clinicName} publishes its privacy notice.`,
  optInNotSuppressedPendingNotice: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपका नंबर STOP या ऑप्ट-आउट में नहीं है।\n\n${clinicName} द्वारा अभी गोपनीयता सूचना (Privacy Notice) प्रकाशित नहीं की गई है, इसलिए स्वचालित स्वीकृति अपडेट और रिमाइंडर रुके हुए हैं।\n\nअपनी आगामी अपॉइंटमेंट की ताज़ा स्थिति देखने के लिए 2 लिखें या सभी विकल्पों के लिए MENU लिखें।`
      : `Your number is not opted out.\n\nAutomated approval updates and reminders are paused only because ${clinicName} has not published its privacy notice yet.\n\nReply 2 anytime to view your upcoming appointments with live status, or MENU for all options.`,
  optOutConfirmed: (lang: WhatsappLang, clinicName: string) =>
    lang === 'hi'
      ? `आपको ${clinicName} के अपॉइंटमेंट संदेशों से हटा दिया गया है। वापस जुड़ने के लिए कभी भी START लिखें।`
      : `You have been opted out of appointment messages from ${clinicName}. Reply START anytime to opt back in.`,
} as const;
