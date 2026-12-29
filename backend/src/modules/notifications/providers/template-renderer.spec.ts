import { describe, expect, it } from 'vitest';
import {
  extractTemplateVariables,
  isWithinQuietHours,
  nextQuietHoursEnd,
  renderTemplate,
  sanitizeNotificationError,
  validateTemplateContent,
} from './template-renderer.js';

describe('template-renderer', () => {
  it('accepts allow-listed variables and extracts them sorted', () => {
    const result = validateTemplateContent({
      subject: 'Reminder {{appointment_number}}',
      bodyText: 'Hi {{patient_name}}, see {{doctor_name}} at {{clinic_name}} on {{appointment_date}} {{appointment_time}}.',
    });
    expect(result.issues).toEqual([]);
    expect(result.variables).toEqual([
      'appointment_date',
      'appointment_number',
      'appointment_time',
      'clinic_name',
      'doctor_name',
      'patient_name',
    ]);
    expect(extractTemplateVariables('{{clinic_name}} {{branch_name}} {{clinic_name}}')).toEqual([
      'branch_name',
      'clinic_name',
    ]);
  });

  it('rejects unsupported variables, scripts, inline handlers, and CRLF subject injection', () => {
    const bad = validateTemplateContent({
      subject: 'Hello\r\nBcc: evil@example.com',
      bodyText: 'Hi {{diagnosis}} <script>alert(1)</script>',
      bodyHtml: '<p onclick="evil()">{{patient_name}}</p><iframe src="https://x.example"></iframe>',
    });
    expect(bad.issues.length).toBeGreaterThanOrEqual(4);
    expect(bad.issues.some((i) => i.reason.includes('newline'))).toBe(true);
    expect(bad.issues.some((i) => i.reason.includes('diagnosis'))).toBe(true);
    expect(bad.issues.some((i) => i.reason.includes('Scripts'))).toBe(true);
  });

  it('HTML-escapes interpolated values when rendering HTML bodies', () => {
    const rendered = renderTemplate(
      {
        subject: 'Visit {{appointment_number}}\r\nInjected',
        bodyText: 'Hello {{patient_name}}',
        bodyHtml: '<p>Hello {{patient_name}}</p>',
      },
      {
        patient_name: '<img src=x onerror=alert(1)>',
        appointment_number: 'MYC-1',
      },
    );
    expect(rendered.subject).toBe('Visit MYC-1 Injected');
    expect(rendered.text).toBe('Hello <img src=x onerror=alert(1)>');
    expect(rendered.html).toBe('<p>Hello &lt;img src=x onerror=alert(1)&gt;</p>');
  });

  it('handles quiet hours including overnight wrap and DST-safe deferral', () => {
    expect(isWithinQuietHours('22:30', '21:00', '08:00')).toBe(true);
    expect(isWithinQuietHours('07:59', '21:00', '08:00')).toBe(true);
    expect(isWithinQuietHours('08:00', '21:00', '08:00')).toBe(false);
    expect(isWithinQuietHours('14:00', '09:00', '17:00')).toBe(true);
    expect(isWithinQuietHours('18:00', '09:00', '17:00')).toBe(false);

    // 22:30 IST = 17:00 UTC; quiet 21:00-08:00 IST should defer to next day >= 08:00 IST (02:30 UTC).
    const deferred = nextQuietHoursEnd(new Date('2026-12-29T17:00:00Z'), 'Asia/Kolkata', '21:00', '08:00');
    expect(deferred.toISOString()).toBe('2026-12-30T02:30:00.000Z');
  });

  it('accepts allow-listed camelCase aliases and UTF-8 Hindi text while rejecting unknown variables', () => {
    const ok = validateTemplateContent({
      bodyText: 'नमस्ते {{patientName}}, डॉक्टर {{doctorName}} ({{clinicName}}, {{branchName}}) {{appointmentDate}} को {{appointmentTime}} बजे।',
    });
    expect(ok.issues).toEqual([]);
    expect(ok.variables).toEqual([
      'appointment_date',
      'appointment_time',
      'branch_name',
      'clinic_name',
      'doctor_name',
      'patient_name',
    ]);
    const rendered = renderTemplate(
      { bodyText: 'नमस्ते {{patientName}}, {{appointmentDate}} {{appointmentTime}}' },
      { patient_name: 'अनीता शर्मा', appointment_date: '30 दिसम्बर 2026', appointment_time: '5:00 pm' },
    );
    expect(rendered.text).toBe('नमस्ते अनीता शर्मा, 30 दिसम्बर 2026 5:00 pm');
    expect(rendered.missingVariables).toEqual([]);

    const bad = validateTemplateContent({ bodyText: 'Hi {{secretToken}} {{patientName}}' });
    expect(bad.issues).toHaveLength(1);
    expect(bad.issues[0].reason).toContain('secretToken');
  });

  it('redacts tokens, emails, and phones from provider error messages', () => {
    const clean = sanitizeNotificationError('Bearer eyJhbG.foo failed for user@example.com +919876543210 api_key=abc123');
    expect(clean).not.toContain('eyJhbG');
    expect(clean).not.toContain('user@example.com');
    expect(clean).not.toContain('9876543210');
    expect(clean).not.toContain('abc123');
  });
});
