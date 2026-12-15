import { useId, useState, type FormEvent } from 'react';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { Button, Dialog } from '../../components/ui/index.ts';
import { api } from '../../services/client.ts';
import type { UserProfile } from '../../services/types.ts';

async function avatarImage(file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
    throw Error('Choose a PNG, JPEG, WebP or GIF image.');
  }
  const image = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 224 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/webp', 0.9);
  } finally {
    image.close();
  }
}

export function ProfileDialog({ profile, onSave, onClose }: {
  profile: UserProfile | null;
  onSave: (profile: UserProfile) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(profile?.name ?? '');
  const [avatar, setAvatar] = useState(profile?.avatar ?? '');
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const formId = useId();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || working) return;
    const form = event.currentTarget;
    setWorking(true);
    setError('');
    try {
      onSave(await api.saveProfile({ name: name.trim(), avatar }));
      if (form.isConnected) onClose();
    } catch (error) {
      setError(String(error));
      setWorking(false);
    }
  }

  return <Dialog title={profile ? 'Edit profile' : 'Set up your profile'} onDismiss={onClose} error={error}
    restoreFocus={() => document.querySelector<HTMLElement>('[popovertarget="profile-menu"]')}
    actions={<Button type="submit" form={formId} variant="primary" disabled={!name.trim() || working}>Save profile</Button>}>
    <form id={formId} onSubmit={save}>
      <label className="field"><span>Name</span><input required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <div className="profile-picture">
        <Avatar name={name} image={avatar} />
        <label className="field"><span>Profile picture (optional)</span>
          <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={working} onChange={async event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (!file) return;
            setWorking(true);
            setError('');
            try {
              setAvatar(await avatarImage(file));
            } catch (error) {
              setError(error instanceof Error ? error.message : 'Could not open this picture.');
            } finally {
              setWorking(false);
            }
          }} />
        </label>
      </div>
      {avatar && <Button type="button" disabled={working} onClick={() => setAvatar('')}>Remove picture</Button>}
    </form>
  </Dialog>;
}
