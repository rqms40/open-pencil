import { describe, expect, test } from 'bun:test'

import {
  accountAuthenticationConfig,
  accountAuthenticationRequest,
  createAccountAuthenticationFixture,
  createVerifiedCredentialAccount
} from '#cloud-tests/helpers/account-authentication'
import { responseJSON } from '#cloud-tests/helpers/response'
import { sql } from 'kysely'
import * as v from 'valibot'

/** A base64url credential id, the shape WebAuthn options require before they will list one. */
const CREDENTIAL_ID = 'dGVzdC1jcmVkZW50aWFs'

const listedPasskeySchema = v.object({
  credentialID: v.string()
})

const credentialListSchema = v.object({
  id: v.string()
})

describe('passkey credentials', () => {
  test('reads a stored credential back as credentialID', async () => {
    const fixture = await createAccountAuthenticationFixture({
      config: { ...accountAuthenticationConfig, passkeysEnabled: true }
    })
    try {
      const account = await createVerifiedCredentialAccount(fixture, {
        email: 'passkey@example.com',
        name: 'Passkey',
        password: 'a sufficiently long password',
        approved: true
      })
      // The column existing deployments already have. Registration writes it; every later passkey
      // call lists it back.
      await sql`
        insert into passkey (id, name, public_key, user_id, credential_id, counter, device_type, backed_up)
        values (${crypto.randomUUID()}, 'Laptop', 'public-key', ${account.userId}, ${CREDENTIAL_ID}, 0, 'singleDevice', false)
      `.execute(fixture.database)
      // Listing and registering only reach an account that has proved the passkey it holds.
      const session = await fixture.database
        .selectFrom('session')
        .select('id')
        .where('userId', '=', account.userId)
        .executeTakeFirstOrThrow()
      await fixture.database
        .insertInto('mfaAssurance')
        .values({
          sessionId: session.id,
          userId: account.userId,
          method: 'passkey',
          verifiedAt: new Date()
        })
        .execute()

      const listed = await fixture.app.fetch(
        accountAuthenticationRequest(
          '/api/auth/passkey/list-user-passkeys',
          undefined,
          account.sessionCookie
        )
      )
      expect(listed.status).toBe(200)
      const passkeys = await responseJSON(listed, v.array(listedPasskeySchema))
      expect(passkeys.map((passkey) => passkey.credentialID)).toEqual([CREDENTIAL_ID])

      const authentication = await fixture.app.fetch(
        accountAuthenticationRequest(
          '/api/auth/passkey/generate-authenticate-options',
          undefined,
          account.sessionCookie
        )
      )
      expect(authentication.status).toBe(200)
      expect(
        (
          await responseJSON(
            authentication,
            v.object({ allowCredentials: v.array(credentialListSchema) })
          )
        ).allowCredentials.map((credential) => credential.id)
      ).toEqual([CREDENTIAL_ID])

      const registration = await fixture.app.fetch(
        accountAuthenticationRequest(
          '/api/auth/passkey/generate-register-options',
          undefined,
          account.sessionCookie
        )
      )
      expect(registration.status).toBe(200)
      expect(
        (
          await responseJSON(
            registration,
            v.object({ excludeCredentials: v.array(credentialListSchema) })
          )
        ).excludeCredentials.map((credential) => credential.id)
      ).toEqual([CREDENTIAL_ID])
    } finally {
      await fixture.close()
    }
  })
})
