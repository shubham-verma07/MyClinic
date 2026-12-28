import { z } from 'zod'

// The content security policy forbids generated code. Without this, zod tries it and the browser reports a violation.
z.config({ jitless: true })
