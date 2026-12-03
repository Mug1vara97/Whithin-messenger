import React, { useState, useCallback, memo, useRef, useLayoutEffect, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ContextMenu } from '../../../shared/ui/molecules/ContextMenu';
import { useClampedMenuPosition } from '../../../shared/lib/hooks/useClampedMenuPosition';
import { FolderPlus, FolderInput, FolderOutput, Pencil, FolderOpen, Trash2 } from 'lucide-react';
import ServerRail from './ServerRail';
import { buildRail, serializeRail } from './serverRailModel';
import { NavLink, useLocation } from 'react-router-dom';
import { useServerContext } from '../../../shared/lib/contexts/useServerContext';
import { useAuthContext } from '../../../shared/lib/contexts/AuthContext';
import { BASE_URL } from '../../../shared/lib/constants/apiEndpoints';
import { Settings, Explore } from '@mui/icons-material';
import ChatOutlinedIcon from '@mui/icons-material/ChatOutlined';
import { NotificationBellButton } from '../../../shared/ui/atoms/NotificationBellButton';
import { isElectronDesktop } from '../../../shared/lib/utils/desktopNotificationBridge';
import styles from './ServerList.module.css';

/** Ключ слота панели под текущий URL (серверы живут на /server/:id, не на /channels/...). */
function getActiveRailKey(pathname) {
  if (!pathname) return null;
  if (pathname === '/discovery' || pathname.startsWith('/discovery/')) return 'discovery';
  if (pathname.startsWith('/channels/@me')) return '@me';
  const serverMatch = pathname.match(/^\/server\/([^/]+)/);
  if (serverMatch?.[1]) return serverMatch[1];
  return null;
}

function foldersChanged(current, next) {
  const signature = (list) => (list || [])
    .map((folder) => `${folder.id}|${folder.expanded ? 1 : 0}|${folder.name}|${(folder.serverIds || []).map(String).join(',')}`)
    .join(';');
  return signature(current) !== signature(next);
}

const ServerList = ({
  onServerSelected,
  onCreateServerClick,
  onSettingsClick,
  onNotificationsClick,
  unreadNotificationsCount = 0,
  unreadCountByServer = {},
  notificationsPanelOpen = false,
}) => {
  const { logout } = useAuthContext();
  const location = useLocation();
  const {
    servers,
    serverFolders,
    isLoading,
    error,
    reorderServers,
    saveServerFolders,
  } = useServerContext();

  const listRootRef = useRef(null);
  const serverScrollRef = useRef(null);
  const [notchTop, setNotchTop] = useState(null);
  const [notchVisible, setNotchVisible] = useState(false);
  const [railMenu, setRailMenu] = useState(null);
  const [folderNameDraft, setFolderNameDraft] = useState('');
  const railMenuRef = useRef(null);
  const railMenuPosition = useClampedMenuPosition(railMenu?.mode === 'name', {
    x: railMenu?.x ?? 0,
    y: railMenu?.y ?? 0,
  }, railMenuRef);
  const activeRailKey = getActiveRailKey(location.pathname);
  const railItems = useMemo(
    () => buildRail(servers || [], serverFolders || []),
    [servers, serverFolders],
  );
  const showNotificationsInRail = !isElectronDesktop();

  const updateRailNotch = useCallback(() => {
    const root = listRootRef.current;
    if (!root || !activeRailKey) {
      setNotchTop(null);
      setNotchVisible(false);
      return;
    }
    const slot = root.querySelector(`[data-rail-slot="${CSS.escape(activeRailKey)}"]`);
    if (!slot) {
      setNotchTop(null);
      setNotchVisible(false);
      return;
    }
    const rootRect = root.getBoundingClientRect();
    const slotRect = slot.getBoundingClientRect();
    const h = 40;
    const centerY = slotRect.top - rootRect.top + slotRect.height / 2;
    setNotchTop(centerY - h / 2);
    setNotchVisible(true);
  }, [activeRailKey]);

  useLayoutEffect(() => {
    updateRailNotch();

    const onResize = () => {
      if (listRootRef.current) {
        listRootRef.current.style.setProperty('--rail-time-out', 'none');
      }
      updateRailNotch();
      requestAnimationFrame(() => {
        listRootRef.current?.style.removeProperty('--rail-time-out');
      });
    };

    window.addEventListener('resize', onResize);
    const root = listRootRef.current;
    let ro;
    if (root && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onResize);
      ro.observe(root);
    }
    return () => {
      window.removeEventListener('resize', onResize);
      ro?.disconnect();
    };
  }, [updateRailNotch, servers, serverFolders, isLoading]);

  React.useEffect(() => {
    console.log('ServerList: Servers updated:', servers);
  }, [servers]);



  const handleDiscoverClick = useCallback(() => {
    onServerSelected?.(null);
  }, [onServerSelected]);

  const handleLogout = useCallback(() => {
    if (window.confirm('Вы уверены, что хотите выйти из аккаунта?')) {
      logout();
    }
  }, [logout]);

  const handleServerListWheel = useCallback((event) => {
    const container = serverScrollRef.current;
    if (!container) return;

    const canScroll = container.scrollHeight > container.clientHeight;
    if (!canScroll) return;

    // Явно прокручиваем контейнер серверов колесом,
    // чтобы не "утекало" на родительские области.
    event.preventDefault();
    container.scrollTop += event.deltaY;
  }, []);


  const closeRailMenu = useCallback(() => {
    setRailMenu(null);
    setFolderNameDraft('');
  }, []);

  useEffect(() => {
    if (railMenu?.mode !== 'name') return undefined;
    const onPointerDown = (event) => {
      if (railMenuRef.current?.contains(event.target)) return;
      closeRailMenu();
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') closeRailMenu();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [railMenu, closeRailMenu]);

  const commitRail = useCallback(async (order, folders) => {
    const memberIds = new Set((servers || []).map((server) => String(server.serverId)));
    const cleaned = (folders || [])
      .map((folder) => ({
        ...folder,
        name: String(folder.name || '').trim().slice(0, 32),
        expanded: folder.expanded !== false,
        serverIds: (folder.serverIds || []).filter((serverId, index, list) => (
          memberIds.has(String(serverId))
          && list.findIndex((candidate) => String(candidate) === String(serverId)) === index
        )),
      }))
      .filter((folder) => folder.name && folder.serverIds.length);

    const folderSave = foldersChanged(serverFolders, cleaned)
      ? saveServerFolders(cleaned)
      : Promise.resolve();
    const currentOrder = (servers || []).map((server) => String(server.serverId));
    const nextOrder = order.map((serverId) => String(serverId));
    const orderSave = currentOrder.join('|') !== nextOrder.join('|')
      ? reorderServers(order)
      : Promise.resolve();
    await Promise.all([folderSave, orderSave]);
  }, [servers, serverFolders, saveServerFolders, reorderServers]);

  const persistFolders = useCallback(async (nextFolders) => {
    const { order } = serializeRail(buildRail(servers, nextFolders));
    await commitRail(order, nextFolders);
  }, [servers, commitRail]);

  const openServerMenu = (event, server) => {
    event.preventDefault();
    event.stopPropagation();
    setFolderNameDraft('');
    setRailMenu({
      x: event.clientX,
      y: event.clientY,
      kind: 'server',
      server,
      mode: 'actions',
    });
  };

  const openFolderMenu = (event, folder) => {
    event.preventDefault();
    event.stopPropagation();
    setFolderNameDraft(folder.name || '');
    setRailMenu({
      x: event.clientX,
      y: event.clientY,
      kind: 'folder',
      folder,
      mode: 'actions',
    });
  };

  const toggleFolder = (folder) => {
    void saveServerFolders((serverFolders || []).map((item) => (
      String(item.id) === String(folder.id)
        ? { ...item, expanded: !item.expanded }
        : item
    )));
  };

  const removeServerFromFolders = (serverId) => (serverFolders || []).map((folder) => ({
    ...folder,
    serverIds: folder.serverIds.filter((id) => String(id) !== String(serverId)),
  }));

  const addServerToFolder = (server, folder) => {
    const without = removeServerFromFolders(server.serverId);
    void persistFolders(without.map((item) => (
      String(item.id) === String(folder.id)
        ? { ...item, serverIds: [...item.serverIds, server.serverId] }
        : item
    )));
    closeRailMenu();
  };

  const createFolderForServer = (server, name) => {
    const folderName = String(name || '').trim().slice(0, 32);
    if (!folderName) return;
    const without = removeServerFromFolders(server.serverId);
    void persistFolders([
      ...without,
      {
        id: crypto.randomUUID(),
        name: folderName,
        expanded: true,
        serverIds: [server.serverId],
      },
    ]);
    closeRailMenu();
  };

  const renameFolder = (folder, name) => {
    const folderName = String(name || '').trim().slice(0, 32);
    if (!folderName) return;
    void persistFolders((serverFolders || []).map((item) => (
      String(item.id) === String(folder.id) ? { ...item, name: folderName } : item
    )));
    closeRailMenu();
  };

  const deleteFolder = (folder) => {
    void persistFolders((serverFolders || []).filter((item) => String(item.id) !== String(folder.id)));
    closeRailMenu();
  };

  const getRailMenuItems = () => {
    const openNameForm = (name) => {
      setFolderNameDraft(name);
      setRailMenu({ ...railMenu, mode: 'name' });
    };
    if (railMenu.kind === 'folder') {
      const { folder } = railMenu;
      return [
        { text: 'Переименовать', icon: <Pencil />, keepOpen: true, onClick: () => openNameForm(folder.name) },
        { text: folder.expanded ? 'Свернуть' : 'Развернуть', icon: <FolderOpen />, onClick: () => toggleFolder(folder) },
        { separator: true },
        { text: 'Удалить папку', icon: <Trash2 />, danger: true, onClick: () => deleteFolder(folder) },
      ];
    }

    const { server } = railMenu;
    const containsServer = (folder) => folder.serverIds.some((id) => String(id) === String(server.serverId));
    const destinations = (serverFolders || []).filter((folder) => !containsServer(folder));
    const items = [
      { text: 'Создать папку', icon: <FolderPlus />, keepOpen: true, onClick: () => openNameForm('Папка') },
    ];
    if (destinations.length) items.push({
      text: 'Переместить в папку',
      icon: <FolderInput />,
      submenuItems: destinations.map((folder) => ({
        text: folder.name,
        onClick: () => addServerToFolder(server, folder),
      })),
    });
    if ((serverFolders || []).some(containsServer)) items.push({
      text: 'Убрать из папки',
      icon: <FolderOutput />,
      onClick: () => void persistFolders(removeServerFromFolders(server.serverId)),
    });
    return items;
  };

  const renderServerButton = (server) => {
    const serverId = String(server.serverId);
    const serverUnreadCount = unreadCountByServer[serverId] || 0;
    const isServerActive = activeRailKey === serverId;
    return (
      <NavLink
        to={`/server/${server.serverId}`}
        className={({ isActive }) =>
          [
            styles['server-button'],
            styles['rail-tab-button'],
            isActive ? styles['rail-tab-active'] : ''
          ]
            .filter(Boolean)
            .join(' ')
        }
        draggable={false}
        title={server.name}
        onDragStart={(e) => e.preventDefault()}
        onContextMenu={(event) => openServerMenu(event, server)}
        onClick={(e) => {
          onServerSelected && onServerSelected(server);
        }}
      >
        {server.avatar ? (
          <img
            src={`${BASE_URL}${server.avatar}`}
            alt={server.name}
            style={{
              width: 'inherit',
              height: 'inherit',
              borderRadius: 'inherit',
              objectFit: 'cover'
            }}
            draggable={false}
            onDragStart={(e) => e.preventDefault()}
            onError={(e) => {
              e.target.style.display = 'none';
              const parent = e.target.parentElement;
              if (parent && !parent.querySelector('.server-fallback')) {
                const fallback = document.createElement('span');
                fallback.className = 'server-fallback';
                fallback.textContent = server.name?.charAt(0)?.toUpperCase() || '?';
                parent.appendChild(fallback);
              }
            }}
          />
        ) : (
          <span>{server.name?.charAt(0)?.toUpperCase() || '?'}</span>
        )}
        {serverUnreadCount > 0 && !isServerActive && (
          <span className={styles['server-unread-badge']} aria-label={`${serverUnreadCount} непрочитанных уведомлений`}>
            {serverUnreadCount > 99 ? '99+' : serverUnreadCount}
          </span>
        )}
      </NavLink>
    );
  };

  const renderServersScroll = () => {
    if (isLoading && (!servers || servers.length === 0)) {
      return (
        <div className={styles['server-list-servers-loading']} aria-busy="true">
          Загрузка…
        </div>
      );
    }

    if (error) {
      return (
        <div className={styles['server-list-servers-error']} title={error}>
          !
        </div>
      );
    }

    return (
      <ServerRail rail={railItems} commit={commitRail} renderServer={renderServerButton}
        toggle={toggleFolder} openMenu={openFolderMenu} activeKey={activeRailKey} unread={unreadCountByServer} />
    );
  };

  return (
    <div ref={listRootRef} className={styles['server-list']}>
      <div
        className={`${styles['rail-selection-notch']} ${notchVisible ? styles['rail-selection-notch--visible'] : ''}`}
        style={notchTop != null ? { transform: `translate3d(0, ${notchTop}px, 0)` } : undefined}
        aria-hidden
      />
        <div className={styles['server-list-stack']}>
          <ul className={styles['server-list-ul']}>
            <li className={styles['server-item']} data-rail-slot="@me">
              <NavLink
                to="/channels/@me"
                className={({ isActive }) =>
                  [
                    styles['server-button'],
                    styles['rail-tab-button'],
                    isActive ? styles['rail-tab-active'] : ''
                  ]
                    .filter(Boolean)
                    .join(' ')
                }
                onClick={() => {
                  onServerSelected && onServerSelected(null);
                }}
                title="Чаты"
              >
                <ChatOutlinedIcon sx={{ fontSize: 22, color: 'inherit' }} />
              </NavLink>
            </li>
          </ul>

          <div
            ref={serverScrollRef} data-rail-viewport
            className={styles['server-list-servers-scroll']}
            onWheel={handleServerListWheel}
          >
            {renderServersScroll()}
          </div>

          <ul className={`${styles['server-list-ul']} ${styles['server-list-bottom']}`}>
            <li className={styles['server-item']}>
              <button
                type="button"
                className={`${styles['server-button']} ${styles['create-button']}`}
                onClick={onCreateServerClick}
              >
                +
              </button>
            </li>
            <li className={styles['server-item']} data-rail-slot="discovery">
              <NavLink
                to="/discovery"
                className={({ isActive }) =>
                  [
                    styles['server-button'],
                    styles['rail-tab-button'],
                    isActive ? styles['rail-tab-active'] : '',
                  ]
                    .filter(Boolean)
                    .join(' ')
                }
                onClick={handleDiscoverClick}
                title="Обзор"
              >
                <Explore sx={{ fontSize: 22, color: 'inherit' }} />
              </NavLink>
            </li>
            {showNotificationsInRail && (
              <li className={styles['server-item']}>
                <NotificationBellButton
                  unreadCount={unreadNotificationsCount}
                  isOpen={notificationsPanelOpen}
                  onClick={onNotificationsClick}
                  variant="rail"
                  iconSize={20}
                  className={`${styles['server-button']} ${styles['notification-button']}`}
                />
              </li>
            )}
            <li className={styles['server-item']}>
              <button
                type="button"
                className={`${styles['server-button']} ${styles['settings-button']}`}
                onClick={onSettingsClick}
                title="Настройки"
              >
                <Settings />
              </button>
            </li>
            <li className={styles['server-item']}>
              <button
                type="button"
                className={`${styles['server-button']} ${styles['logout-button']}`}
                onClick={handleLogout}
                title="Выйти из аккаунта"
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                  <polyline points="16,17 21,12 16,7" />
                  <line x1="21" y1="12" x2="9" y2="12" />
                </svg>
              </button>
            </li>
          </ul>
        </div>
      {railMenu?.mode === 'actions' && (
        <ContextMenu
          isOpen
          position={{ x: railMenu.x, y: railMenu.y }}
          onClose={closeRailMenu}
          items={getRailMenuItems()}
        />
      )}
      {railMenu?.mode === 'name' && createPortal(
        <form
          ref={railMenuRef}
          className={`whithin-menu ${styles['server-rail-menu']}`}
          style={{ top: railMenuPosition.y, left: railMenuPosition.x }}
          onSubmit={(event) => {
            event.preventDefault();
            if (railMenu.kind === 'server') createFolderForServer(railMenu.server, folderNameDraft);
            else renameFolder(railMenu.folder, folderNameDraft);
          }}
        >
          <input
            className={styles['server-rail-menu-input']}
            value={folderNameDraft}
            maxLength={32}
            autoFocus
            aria-label="Название папки"
            placeholder="Название папки"
            onChange={(event) => setFolderNameDraft(event.target.value)}
          />
        </form>,
        document.body,
      )}

    </div>
  );
};

export default memo(ServerList, (prevProps, nextProps) => {
  return (
    prevProps.userId === nextProps.userId &&
    prevProps.selectedServerId === nextProps.selectedServerId &&
    prevProps.onServerSelected === nextProps.onServerSelected &&
    prevProps.unreadNotificationsCount === nextProps.unreadNotificationsCount &&
    prevProps.unreadCountByServer === nextProps.unreadCountByServer
  );
});
