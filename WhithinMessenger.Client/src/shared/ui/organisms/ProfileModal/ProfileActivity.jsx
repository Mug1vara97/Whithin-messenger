import useElapsedTime from '../../../lib/hooks/useElapsedTime';
import { useState } from 'react';
import SportsEsportsOutlinedIcon from '@mui/icons-material/SportsEsportsOutlined';
import DesktopWindowsOutlinedIcon from '@mui/icons-material/DesktopWindowsOutlined';
import { MEDIA_BASE_URL } from '../../../lib/constants/apiEndpoints';
import './ProfileActivity.css';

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
            <span>Показывать друзьям игры и время в них</span>
          </label>
          {settings.enabled && (
            <label className="profile-activity__toggle">
              <input type="checkbox" checked={settings.includeApps}
                onChange={event => settings.setIncludeApps(event.target.checked)} />
              <span>Также показывать приложения</span>
            </label>
          )}
          {settings.enabled && !settings.activity && (
            <p className="profile-activity__hint">{settings.includeApps ? 'Запустите игру или откройте поддерживаемое приложение.' : 'Запустите поддерживаемую игру.'}</p>
          )}
          {settings.activity && !settings.published && (
            <p className="profile-activity__hint">Сервер не подтвердил публикацию.</p>
          )}
        </>
      )}
    </section>
  );
}
