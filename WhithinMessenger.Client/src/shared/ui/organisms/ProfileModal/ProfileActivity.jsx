import { useEffect, useState } from 'react';
import SportsEsportsOutlinedIcon from '@mui/icons-material/SportsEsportsOutlined';
import DesktopWindowsOutlinedIcon from '@mui/icons-material/DesktopWindowsOutlined';
import { MEDIA_BASE_URL } from '../../../lib/constants/apiEndpoints';
import './ProfileActivity.css';

function useElapsedTime(startedAt) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!startedAt) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);

  const from = Date.parse(startedAt);
  if (!Number.isFinite(from)) return null;
  const seconds = Math.max(0, Math.floor((now - from) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes >= 60
    ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
    : minutes > 0 ? `${minutes} мин` : 'меньше минуты';
}

export default function ProfileActivity({ activity, settings }) {
  const elapsed = useElapsedTime(activity?.startedAt);
  const [failedIcon, setFailedIcon] = useState(null);
  if (!activity && !settings?.supported) return null;
  const game = activity?.kind === 'game';
  const icon = /^\d{16,21}$/.test(activity?.applicationId || '') && /^[a-f\d]{32}$/i.test(activity?.iconHash || '')
    ? `${MEDIA_BASE_URL}/api/activity/icon/${activity.applicationId}/${activity.iconHash}`
    : null;

  return (
    <section className="profile-modal__panel profile-activity" aria-label="Активность">
      <h2 className="profile-hero__bio-label">Активность</h2>
      {activity && (
        <div className="profile-activity__current">
          <span className="profile-activity__icon" aria-hidden="true">
            {icon && failedIcon !== icon ? <img src={icon} alt="" onError={() => setFailedIcon(icon)} />
              : game ? <SportsEsportsOutlinedIcon fontSize="small" /> : <DesktopWindowsOutlinedIcon fontSize="small" />}
          </span>
          <div className="profile-activity__details">
            <span>{game ? 'Играет в' : 'Использует'}</span>
            <strong title={activity.name}>{activity.name}</strong>
            {elapsed && <span>{elapsed}</span>}
          </div>
        </div>
      )}
      {settings?.supported && (
        <>
          <label className="profile-activity__toggle">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => settings.setEnabled(event.target.checked)}
            />
            <span>Показывать друзьям с этого ПК</span>
          </label>
          {settings.enabled && !settings.activity && (
            <p className="profile-activity__hint">Запустите игру или откройте поддерживаемое приложение.</p>
          )}
          {settings.activity && !settings.published && (
            <p className="profile-activity__hint">Сервер не подтвердил публикацию.</p>
          )}
        </>
      )}
    </section>
  );
}
