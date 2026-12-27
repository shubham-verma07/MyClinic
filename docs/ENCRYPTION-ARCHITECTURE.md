# Encryption architecture

## What is encrypted

| Data | Where | How |
|---|---|---|
| WhatsApp access tokens | `whatsapp_accounts.access_token_encrypted` | Clinic data key |
| Google OAuth refresh tokens | `google_calendar_accounts.refresh_token_encrypted` | Clinic data key |
| Other integration secrets, e.g. a webhook app secret | `integration_secrets.value_encrypted` | Clinic data key |
| Patient phone numbers | `patients.phone_encrypted`, `phone_index` | Clinic data key, plus a keyed hash for lookup |
| Two-step sign-in secrets | `user_mfa.secret_wrapped` | Master key directly |
| Backups | Files outside the server | age, public key only on the server |
| Passwords, one-time links, refresh tokens, recovery codes | Hashes only | Argon2id for passwords, SHA-256 for random tokens |

**Not encrypted by the application:** patient names, appointment times and audit entries. Staff search names by
part of the word, which encryption would prevent. Use an encrypted disk or managed database for these.

Phase 1 has no WhatsApp or Google connection. Their columns, the encryption and key rotation exist and are
tested; Phase 2 only calls them.

## Two levels of keys

    AWS KMS master key  (never leaves KMS)
      └─ wraps one set of data keys per clinic  (tenant_data_keys, stored wrapped)
           ├─ ENCRYPTION, versioned: AES-256-GCM for values
           └─ LOOKUP: HMAC-SHA-256 for exact phone search

- A copy of the database alone reveals nothing: the data keys in it can only be opened by KMS.
- Every clinic has its own keys. The same phone number gives a different index in each clinic.
- Clinic, column and row are authenticated with each value. A ciphertext that is copied to another row or clinic
  does not decrypt.
- KMS receives clinic and purpose as encryption context, which appears in CloudTrail and binds the wrapped key.
- Open data keys stay in the memory of the API for up to five minutes. If KMS is down, sign-in
  with an app code fails at once (recovery codes still work), and patient records fail when those five minutes are over.
  The rest of the API works.

| Code | Task |
|---|---|
| `src/crypto/key-manager.ts` | Master key: `AwsKeyManager`, `LocalKeyManager` |
| `src/crypto/crypto.service.ts` | Data keys, rotation, re-encryption |
| `src/crypto/tenant-cipher.ts` | Encrypts and decrypts values. **Add new encrypted columns to its list**, or rotation misses them |
| `src/crypto/integration-secrets.service.ts` | Stores and reads integration secrets |

Usage in Phase 2:

    const cipher = await crypto.forTenant(ctx);        // before the transaction opens
    cipher.encrypt('whatsapp_accounts.access_token_encrypted', id, token);

## Setting up AWS KMS

1. Create a symmetric encryption key in `ap-south-1` and turn on automatic yearly rotation.
2. Create an IAM user or role for the API with this policy only:

       { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow",
         "Action": ["kms:Encrypt", "kms:Decrypt"], "Resource": "<key ARN>",
         "Condition": { "StringEquals": { "kms:EncryptionContext:app": "clinic" } } }] }

3. In `.env` set `KMS_PROVIDER=aws`, `KMS_KEY_ID` (the ARN), `AWS_REGION` and the credentials.
4. Forbid key deletion to everyone who does not need it. **Without the master key, all encrypted data is lost for
   good, backups included.**

`KMS_PROVIDER=local` keeps the master key in `.env`, next to the data. It is meant for development, and a
production process refuses it unless `ALLOW_LOCAL_KMS=true`. Another provider needs one class with `wrap` and
`unwrap`.

## Rotation

| What | When | How |
|---|---|---|
| KMS key material | Yearly | Automatic in KMS, nothing to do here |
| Data keys | A key may have leaked, or by policy | `docker compose run --rm rotate-keys data` |
| Another master key in the same AWS account | Key replacement | Change `KMS_KEY_ID`, restart, `rotate-keys master`. Keep the old key until it finished |
| Local to local | Development | Put the new key first in `ENCRYPTION_LOCAL_KEYS`, keep the old one behind it, `rotate-keys master`, remove the old one |

Both commands may run while the API is in use, and can be repeated after an interruption. Old data key versions
stay in the table, because backups may need them. A leaked token must also be revoked at Meta or Google.

Limits: moving from `local` to `aws` needs a short script that can use both (shown in
`test/encryption.spec.ts`), so start production with `aws`. The LOOKUP key has no rotation command, since every
index would have to be computed again.

## Verified

Unit and integration tests cover round trips, changed bytes, swapped rows and clinics, parallel first use,
rotation of all four columns, and a change of master key. The AWS adapter was tested against a KMS emulator.
**It has not been run against a real AWS account.**
