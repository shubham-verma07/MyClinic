import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import type { ClinicRole } from '../src/generated/prisma/enums.js';
import { currentStep, totpCode } from '../src/modules/identity/totp.js';
import { PasswordService } from '../src/modules/identity/password.service.js';

export const PASSWORD = 'correct horse battery';
export const uniq = (prefix: string) => `${prefix}-${randomBytes(5).toString('hex')}`;
export const uniqEmail = (prefix: string) => `${uniq(prefix)}@test.example`;
export const tokenOf = (link: { url: string }) => link.url.split('#token=')[1];

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** What an authenticator app does with the secret. `offset` picks a neighbouring time step: codes work once. */
export function appCode(secret: string, offset = 0): string {
  const bits = [...secret].map((c) => BASE32.indexOf(c).toString(2).padStart(5, '0')).join('');
  return totpCode(Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2))), currentStep() + offset);
}

type Method = 'get' | 'post' | 'patch' | 'put' | 'delete';

/** One person in one browser: keeps the access token and sends a stable client address. */
export class Client {
  readonly ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  accessToken?: string;
  cookie?: string;

  constructor(private readonly server: Parameters<typeof request>[0], public clinicId?: string) {}

  call(method: Method, path: string, body?: object, headers: Record<string, string> = {}) {
    const req = request(this.server)[method](`/api/v1${path}`).set('X-Forwarded-For', this.ip);
    if (this.accessToken) req.set('Authorization', `Bearer ${this.accessToken}`);
    if (this.clinicId) req.set('X-Clinic-Id', this.clinicId);
    if (this.cookie) req.set('Cookie', this.cookie);
    for (const [k, v] of Object.entries(headers)) req.set(k, v);
    return body ? req.send(body) : req;
  }

  get = (path: string, headers?: Record<string, string>) => this.call('get', path, undefined, headers);
  post = (path: string, body: object = {}) => this.call('post', path, body);
  patch = (path: string, body: object) => this.call('patch', path, body);

  adopt(res: request.Response): this {
    this.accessToken = res.body.accessToken;
    const cookies = res.headers['set-cookie'] as unknown as string[] | undefined;
    if (cookies?.[0]) this.cookie = cookies[0].split(';')[0];
    return this;
  }

  put = (path: string, body: object) => this.call('put', path, body);

  /** Turns two-step sign-in on for this account and session. */
  async enableMfa(password = PASSWORD): Promise<{ secret: string; recoveryCodes: string[] }> {
    const { body: { secret } } = await this.post('/auth/mfa/setup', { password });
    const res = await this.post('/auth/mfa/confirm', { code: appCode(secret, -1) });
    if (res.status !== 200) throw new Error(`mfa failed: ${res.status} ${JSON.stringify(res.body)}`);
    return { secret, recoveryCodes: res.body.recoveryCodes };
  }

  async login(email: string, password = PASSWORD): Promise<this> {
    const res = await this.post('/auth/login', { email, password });
    if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return this.adopt(res);
  }
}

export interface ClinicFixture {
  id: string;
  name: string;
  adminEmail: string;
  admin: Client;
}

export class Harness {
  private constructor(
    readonly app: NestExpressApplication,
    readonly owner: pg.Client,
    readonly superAdmin: Client,
    readonly superAdminEmail: string,
  ) {}

  static async start(): Promise<Harness> {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
    configureApp(app);
    await app.init();

    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    const email = uniqEmail('root');
    const id = randomUUID();
    await owner.query('INSERT INTO users (id, email, full_name, is_super_admin) VALUES ($1, $2, $3, true)', [id, email, 'Root Operator']);
    await owner.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [id, await new PasswordService().hash(PASSWORD)]);
    const superAdmin = await new Client(app.getHttpServer()).login(email);
    await superAdmin.enableMfa();
    return new Harness(app, owner, superAdmin, email);
  }

  async stop(): Promise<void> {
    await this.owner.end();
    await this.app.close();
  }

  client(clinicId?: string): Client {
    return new Client(this.app.getHttpServer(), clinicId);
  }

  /** Registers a clinic through the API and signs its admin in through the invitation. */
  async clinic(): Promise<ClinicFixture> {
    const slug = uniq('clinic');
    const adminEmail = uniqEmail('admin');
    const res = await this.superAdmin.post('/platform/clinics', {
      name: `Clinic ${slug}`, slug, admin: { displayName: 'Clinic Admin', email: adminEmail },
    });
    if (res.status !== 201) throw new Error(`clinic failed: ${JSON.stringify(res.body)}`);
    const id: string = res.body.clinic.id;
    return { id, name: res.body.clinic.name, adminEmail, admin: await this.accept(res.body.invitation, id) };
  }

  async accept(link: { url: string }, clinicId: string, password = PASSWORD): Promise<Client> {
    const client = this.client(clinicId);
    const res = await client.post('/auth/invitations/accept', { token: tokenOf(link), password });
    if (res.status !== 200) throw new Error(`accept failed: ${JSON.stringify(res.body)}`);
    return client.adopt(res);
  }

  async staff(clinic: ClinicFixture, roles: ClinicRole[], email = uniqEmail('staff')) {
    const res = await clinic.admin.post('/clinic/staff', { email, displayName: 'Staff Member', roles });
    if (res.status !== 201) throw new Error(`staff failed: ${JSON.stringify(res.body)}`);
    return { id: res.body.staff.id as string, email, client: await this.accept(res.body.invitation, clinic.id) };
  }
}
