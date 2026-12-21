import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';
import { AuthError } from './auth.errors.js';

const transporter = env.SMTP_HOST
  ? nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE === 'true',
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
    })
  : null;

export function emailDeliveryConfigured() {
  return Boolean(transporter && env.SMTP_FROM);
}

export async function sendOperationalNotification(email: string, subject: string, message: string, branded = false) {
  if (!transporter || !env.SMTP_FROM) throw new Error('EMAIL_NOT_CONFIGURED');
  const html = branded ? enquiryEmailHtml(message) : undefined;
  await transporter.sendMail({ from: env.SMTP_FROM, to: email, subject, text: message, html });
}

function enquiryEmailHtml(message: string) {
  const escaped = message.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
  const lines = escaped.split('\n');
  const link = lines.at(-1);
  const hasLink = /^https?:\/\//.test(link ?? '');
  const content = (hasLink ? lines.slice(0, -1) : lines).join('<br>');
  return `<div style="font-family:Arial,sans-serif;color:#17171b;max-width:600px;margin:auto;border:1px solid #e4e4e7">
    <div style="background:#101114;color:#fff;padding:18px 24px;border-bottom:4px solid #c8102e"><strong>VIRTUAL RAKSHA KAVACH</strong></div>
    <div style="padding:24px;line-height:1.6">${content}${hasLink ? `<a style="color:#a10d25;font-weight:700" href="${link}">Open enquiry in the Admin Portal</a>` : ''}</div>
  </div>`;
}

export async function sendAccountLink(
  email: string,
  purpose: 'email change' | 'account activation',
  token: string,
) {
  if (!transporter || !env.SMTP_FROM) {
    throw new AuthError(503, 'EMAIL_NOT_CONFIGURED', 'Account email delivery is not configured.');
  }
  const path = purpose === 'email change' ? '/verify-email-change' : '/invite/accept';
  const link = new URL(path, env.FRONTEND_URL);
  link.searchParams.set('token', token);
  const subject = {
    'email change': 'Confirm your Virtual Raksha Kavach email address',
    'account activation': 'Activate your Virtual Raksha Kavach customer account',
  }[purpose];
  await transporter.sendMail({
    from: env.SMTP_FROM,
    to: email,
    subject,
    text: `Use this one-time link to ${
      purpose === 'email change'
        ? 'confirm your new email address'
        : 'activate your account and set a password'
    }: ${link.toString()}\n\nIf you did not request this, you can ignore this email.`,
  });
}
