import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Avatar } from '../../components/ui/Avatar.tsx';
import { Button } from '../../components/ui/index.ts';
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
  const dialog = useRef<HTMLDialogElement>(null);

  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || working) return;
    setWorking(true);
    setError('');
    try {
      onSave(await api.saveProfile({ name: name.trim(), avatar }));
    } catch (error) {
      setError(String(error));
      setWorking(false);
    }
  }

  return <dialog ref={dialog} className="panel profile-dialog" aria-labelledby="profile-title" onCancel={event => {
    event.preventDefault();
    if (profile && !working) onClose();
  }}>
    <h2 id="profile-title">{profile ? 'Edit profile' : 'Set up your profile'}</h2>
    <form onSubmit={save}>
      <label className="field"><span>Name</span><input autoFocus required maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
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
      {error && <div className="alert error" role="alert">{error}</div>}
      <div className="button-group profile-actions">
        {profile && <Button type="button" disabled={working} onClick={onClose}>Cancel</Button>}
        <Button type="submit" variant="primary" disabled={!name.trim() || working}>Save profile</Button>
      </div>
    </form>
  </dialog>;
}
