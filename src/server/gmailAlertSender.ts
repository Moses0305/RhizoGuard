import nodemailer from 'nodemailer';

export function createGmailAlertSender(env: Record<string, string | undefined>) {
  const user = env.RHIZOGUARD_GMAIL_USER?.trim();
  const pass = env.RHIZOGUARD_GMAIL_APP_PASSWORD?.replace(/\s/g, '');
  if (!user || !/^[a-z0-9][a-z0-9._+-]*@(?:gmail|googlemail)\.com$/i.test(user) ||
      !pass || !/^[a-z0-9]{16}$/i.test(pass)) return undefined;

  const transport = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user, pass },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    disableFileAccess: true,
    disableUrlAccess: true,
  });

  return {
    verify: () => transport.verify(),
    async send(to: string, subject: string, text: string) {
      const result = await transport.sendMail({ from: { name: 'RhizoGuard', address: user }, to, subject, text });
      return result.accepted.some((address) => address.toLowerCase() === to.toLowerCase());
    },
  };
}
