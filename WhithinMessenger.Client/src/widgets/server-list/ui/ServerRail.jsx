import React, { Fragment, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, pointerWithin,
  useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import FolderRoundedIcon from '@mui/icons-material/FolderRounded';
import { BASE_URL } from '../../../shared/lib/constants/apiEndpoints';
import { moveRail, serializeRail } from './serverRailModel';
import styles from './ServerList.module.css';

function DropZone({ target, zone }) {
  const { setNodeRef, isOver } = useDroppable({
    id: zone + ':' + target, data: { target, zone },
  });
  return <span ref={setNodeRef} aria-hidden="true" className={styles.dropZone}
    data-zone={zone} data-over={isOver || undefined} />;
}

function RailRow({ id, groupPosition, slot, children }) {
  const { setNodeRef, listeners, attributes, isDragging } = useDraggable({ id });
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} className={styles.railRow}
      data-group={groupPosition} data-rail-slot={slot} data-dragging={isDragging || undefined}>
      {children}
      {['before', 'inside', 'after'].map(zone => <DropZone key={zone} target={id} zone={zone} />)}
    </div>
  );
}

function Avatar({ server }) {
  return server.avatar
    ? <img src={BASE_URL + server.avatar} alt="" draggable={false} />
    : server.name?.charAt(0)?.toUpperCase();
}

// Pointer hit boxes stay in place while the preview follows the pointer.
// Only the highlighted drop zone can change membership or position.
function collision(args) {
  if (!args.pointerCoordinates) return closestCenter(args);
  return pointerWithin(args).filter(({ id }) => {
    const node = args.droppableContainers.find(container => container.id === id)?.node.current;
    const viewport = node?.closest('[data-rail-viewport]')?.getBoundingClientRect();
    return viewport && args.pointerCoordinates.y >= viewport.top && args.pointerCoordinates.y <= viewport.bottom;
  });
}

export default function ServerRail({ rail, commit, renderServer, toggle, openMenu, activeKey, unread }) {
  const [active, setActive] = useState(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor),
  );
  const activeGroup = rail.find(group => group.key === active || group.members.some(s => String(s.serverId) === active));
  const preview = activeGroup?.members.find(s => String(s.serverId) === active);
  function finish({ active: source, over }) {
    setActive(null);
    if (!over) return;
    const { target, zone } = over.data.current;
    const next = moveRail(rail, source.id, target, zone);
    if (next !== rail) {
      const { order, folders } = serializeRail(next);
      void commit(order, folders);
    }
  }
  return (
    <DndContext sensors={sensors} collisionDetection={collision}
      onDragStart={({ active: source }) => setActive(source.id)}
      onDragCancel={() => setActive(null)} onDragEnd={finish}>
      <div className={styles.railRows}>
        {rail.map(({ key, folder, members }) => {
          const expanded = folder?.expanded;
          const hasActive = members.some(s => String(s.serverId) === activeKey);
          const count = members.reduce((sum, s) => sum + (unread[s.serverId] || 0), 0);
          return <Fragment key={key}>
            {folder && <RailRow id={key} groupPosition={expanded ? 'header' : undefined}
              slot={!expanded && hasActive ? activeKey : undefined}>
              <button type="button" className={styles['server-folder']} title={folder.name}
                aria-label={folder.name} aria-expanded={expanded} onClick={() => toggle(folder)}
                onContextMenu={event => openMenu(event, folder)}>
                {expanded ? <FolderRoundedIcon className={styles.folderGlyph} /> : members.slice(0, 4).map(s =>
                  <span key={s.serverId} className={styles['server-folder-mini']}><Avatar server={s} /></span>)}
                {!expanded && !hasActive && count > 0 && <span className={styles['server-unread-badge']}>{count > 99 ? '99+' : count}</span>}
              </button>
            </RailRow>}
            {(!folder || expanded) && members.map((s, index) =>
              <RailRow key={s.serverId} id={String(s.serverId)} slot={String(s.serverId)}
                groupPosition={folder && (index === members.length - 1 ? 'last' : 'member')}>
                {renderServer(s)}
              </RailRow>)}
          </Fragment>;
        })}
        <DropZone zone="end" target="" />
      </div>
      {createPortal(<DragOverlay dropAnimation={null} style={{ pointerEvents: 'none' }}>
        {activeGroup && <div className={styles.railGhost}>
          {preview ? <Avatar server={preview} /> : <FolderRoundedIcon />}
        </div>}
      </DragOverlay>, document.body)}
    </DndContext>
  );
}
