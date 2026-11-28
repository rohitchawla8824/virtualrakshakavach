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

export async function sendOperationalNotification(email: string, subject: string, message: string) {
  if (!transporter || !env.SMTP_FROM) throw new Error('EMAIL_NOT_CONFIGURED');
  await transporter.sendMail({ from: env.SMTP_FROM, to: email, subject, text: message });
}

export async function sendAccountLink(
  email: string,
  purpose: 'password reset' | 'email change' | 'account activation',
  token: string,
) {
  if (!transporter || !env.SMTP_FROM) {
    throw new AuthError(503, 'EMAIL_NOT_CONFIGURED', 'Account email delivery is not configured.');
  }
  const path =
    purpose === 'password reset'
      ? '/reset-password'
      : purpose === 'email change'
        ? '/verify-email-change'
        : '/invite/accept';
  const link = new URL(path, env.FRONTEND_URL);
  link.searchParams.set('token', token);
  const subject = {
    'password reset': 'Reset your Virtual Raksha Kavach password',
    'email change': 'Confirm your Virtual Raksha Kavach email address',
    'account activation': 'Activate your Virtual Raksha Kavach customer account',
  }[purpose];
  await transporter.sendMail({
    from: env.SMTP_FROM,
    to: email,
    subject,
    text: `Use this one-time link to ${
      purpose === 'password reset'
        ? 'reset your password'
        : purpose === 'email change'
          ? 'confirm your new email address'
          : 'activate your account and set a password'
    }: ${link.toString()}\n\nIf you did not request this, you can ignore this email.`,
  });
}
