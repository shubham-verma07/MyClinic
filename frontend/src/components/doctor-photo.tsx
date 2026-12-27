import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/common'
import { Button } from '@/components/ui/button'
import { api, apiImage } from '@/lib/api'
import { scheduleChanged } from '@/lib/schedule'
import type { Doctor } from '@/lib/types'
import { cn } from '@/lib/utils'

type Person = Pick<Doctor, 'id' | 'displayName' | 'photoUpdatedAt'>
const initials = (name: string) => name.replace(/^Dr\.?\s+/i, '').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase()

/** Decorative: the name always stands beside it. */
export function DoctorPhoto({ clinicId, doctor, className }: { clinicId: string; doctor: Person; className?: string }) {
  const photo = useQuery({
    queryKey: ['clinic', clinicId, 'photo', doctor.id, doctor.photoUpdatedAt], enabled: doctor.photoUpdatedAt !== null, staleTime: Infinity,
    queryFn: () => apiImage(`/doctors/${doctor.id}/photo`, { clinicId }),
  })
  const shape = cn('size-14 shrink-0 rounded-lg', className)
  return photo.data
    ? <img src={photo.data} alt="" className={cn(shape, 'object-cover')} />
    : <div aria-hidden className={cn(shape, 'grid place-content-center bg-secondary text-lg font-semibold')}>{initials(doctor.displayName)}</div>
}

const SIZE = 256
/** A square from the middle. Small enough to store, and re-encoding drops the camera's location data. */
async function toSquare(file: File): Promise<Blob> {
  const image = await createImageBitmap(file).catch(() => { throw new Error('This file is not a picture that the browser can open.') })
  const side = Math.min(image.width, image.height)
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE })
  canvas.getContext('2d')!.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIZE, SIZE)
  return new Promise((resolve, reject) =>
    // Browsers without a WebP encoder return PNG here, which the server takes as well
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be prepared.'))), 'image/webp', 0.85))
}

export function PhotoButtons({ clinicId, doctor }: { clinicId: string; doctor: Person }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)

  async function upload(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try {
      await api(`/doctors/${doctor.id}/photo`, { method: 'PUT', clinicId, body: await toSquare(file) })
      await scheduleChanged(clinicId)
      toast.success('Picture saved')
    } catch (error) { toast.error((error as Error).message) }
    setBusy(false)
  }

  return (
    <>
      <input
        ref={input} type="file" accept="image/*" className="sr-only" tabIndex={-1} aria-label={`Picture of ${doctor.displayName}`}
        onChange={(e) => { void upload(e.target.files?.[0]); e.target.value = '' }}
      />
      <Button variant="outline" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? 'Saving…' : doctor.photoUpdatedAt ? 'Change picture' : 'Add picture'}
      </Button>
      {doctor.photoUpdatedAt && (
        <ConfirmButton
          label="Remove picture" confirm="Remove picture" done="Picture removed" title={`Remove the picture of ${doctor.displayName}?`}
          description="Their initials are shown instead." destructive
          action={async () => { await api(`/doctors/${doctor.id}/photo`, { method: 'DELETE', clinicId }); await scheduleChanged(clinicId) }}
        />
      )}
    </>
  )
}
