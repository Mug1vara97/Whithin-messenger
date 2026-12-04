import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { DragDropContext, Droppable } from '@hello-pangea/dnd';
import { CategoryItem, ChannelItem, EventSidebarItem } from '../../../../shared/ui/molecules';
import { reorderCategories, moveChatBetweenCategories } from '../../../../shared/lib/dnd';
import voiceChannelService from '../../../../shared/lib/services/voiceChannelService';
import { useCallStore } from '../../../../shared/lib/stores/callStore';
import {
  findChannelInCategories,
  getChannelDisplayName,
  mergeCallOnlyIntoCategories,
} from '../../../../shared/lib/voice/callOnlyVoiceChannels';
import { filterUpcomingEvents } from '../../../../entities/server-event';
import EventAvailableOutlinedIcon from '@mui/icons-material/EventAvailableOutlined';
import './CategoriesList.css';
import { appToast } from '../../../../shared/lib/utils/appToast';

const VOICE_TYPE_GUID = "44444444-4444-4444-4444-444444444444";
const getChannelTypeValue = (channel) =>
  channel?.chatType ??
  channel?.ChatType ??
  channel?.chatTypeId ??
  channel?.typeId ??
  channel?.TypeId;

const isVoiceChannelChat = (chat) => {
  const typeValue = getChannelTypeValue(chat);
  return (
    typeValue === 4 ||
    typeValue === '4' ||
    typeValue === VOICE_TYPE_GUID
  );
};

const CategoriesList = ({ 
  categories = [],
  selectedChat,
  unreadCountByChat = {},
  onChatClick,
  onAddChannel,
  onChannelContextMenu,
  onCategoryContextMenu,
  onChannelSettings,
  onEmptySpaceContextMenu,
  canManageChannels = false,
  connection,
  serverId,
  userId,
  userName,
  onCategoriesReordered,
  onChatsReordered,
  onServerDataUpdated,
  events = [],
  selectedEventId = null,
  onEventClick,
  onEventsHeaderClick,
}) => {
  const [localCategories, setLocalCategories] = useState(categories);
  const isInCall = useCallStore((state) => state.isInCall);
  const currentRoomId = useCallStore((state) => state.currentRoomId);
  const currentCallServerId = useCallStore((state) => state.currentCallServerId);
  const callOnlyVoiceChannels = useCallStore((state) => state.callOnlyVoiceChannels);

  useEffect(() => {
    setLocalCategories(categories);
  }, [categories]);

  const displayCategories = useMemo(
    () =>
      mergeCallOnlyIntoCategories(
        localCategories,
        callOnlyVoiceChannels,
        currentRoomId,
        isInCall,
        currentCallServerId,
        serverId
      ),
    [localCategories, callOnlyVoiceChannels, isInCall, currentRoomId, currentCallServerId, serverId]
  );

  const upcomingEvents = useMemo(() => filterUpcomingEvents(events), [events]);

  // Подключаемся к voice-server для получения участников голосовых каналов
  const voiceServiceConnectedRef = useRef(false);
  const subscribedChannelsRef = useRef(new Set());
  
  // Подключаемся к voice-server при монтировании
  useEffect(() => {
    if (!voiceServiceConnectedRef.current) {
      voiceChannelService.connect();
      voiceServiceConnectedRef.current = true;
    }
    
    return () => {
      // При размонтировании отписываемся от всех каналов
      subscribedChannelsRef.current.forEach(channelId => {
        voiceChannelService.unsubscribeFromChannel(channelId);
      });
      subscribedChannelsRef.current.clear();
    };
  }, []);
  
  // Подписываемся на голосовые каналы при изменении категорий
  useEffect(() => {
    const voiceChannelIds = new Set();

    if (displayCategories?.length) {
      displayCategories.forEach((category) => {
        const chats = category.chats || category.Chats || [];
        chats.forEach((chat) => {
          if (isVoiceChannelChat(chat)) {
            const channelId = chat.chatId || chat.ChatId;
            if (channelId) voiceChannelIds.add(String(channelId));
          }
        });
      });
    }

    if (voiceChannelIds.size === 0) return;
    
    // Подписываемся на новые каналы
    voiceChannelIds.forEach(channelId => {
      if (!subscribedChannelsRef.current.has(channelId)) {
        voiceChannelService.subscribeToChannel(channelId);
        subscribedChannelsRef.current.add(channelId);
      }
    });
    
    // Отписываемся от каналов которые больше не существуют
    subscribedChannelsRef.current.forEach(channelId => {
      if (!voiceChannelIds.has(channelId)) {
        voiceChannelService.unsubscribeFromChannel(channelId);
        subscribedChannelsRef.current.delete(channelId);
      }
    });
  }, [displayCategories]);

  useEffect(() => {
    console.log('CategoriesList: Connection received:', connection, 'State:', connection?.state);
    if (!connection || connection.state !== 'Connected') return;

    const handleCategoriesReordered = () => {
      if (onCategoriesReordered) {
        onCategoriesReordered();
      }
    };

    const handleChatsReordered = () => {
      if (onChatsReordered) {
        onChatsReordered();
      }
    };

    const handleChatCreated = (newChat, categoryId) => {
      console.log('CategoriesList: ChatCreated event received:', { newChat, categoryId });
      const isPrivate = newChat.isPrivate === true || newChat.IsPrivate === true;
      if (isPrivate) {
        const memberIds = (newChat.members || newChat.Members || []).map(m => m.userId ?? m.UserId ?? m.user_id).filter(Boolean);
        const hasAccess = userId && memberIds.some(id => String(id) === String(userId));
        if (!hasAccess) return;
      }

      const updatedCategories = localCategories.map(cat => {
        if ((cat.categoryId || cat.CategoryId) === categoryId) {
          return {
            ...cat,
            chats: [...(cat.chats || cat.Chats || []), newChat]
          };
        }
        return cat;
      });
      
      setLocalCategories(updatedCategories);
      
      // Вызываем onServerDataUpdated для передачи данных в HomePage
      if (onServerDataUpdated) {
        console.log('CategoriesList: Calling onServerDataUpdated with updated categories');
        onServerDataUpdated({ categories: updatedCategories });
      }
    };

    const handleChatDeleted = (chatId) => {
      setLocalCategories(prev => prev.map(cat => ({
        ...cat,
        chats: (cat.chats || cat.Chats || []).filter(chat => 
          (chat.chatId || chat.ChatId) !== chatId
        )
      })));
    };

    const handleCategoryCreated = (newCategory) => {
      setLocalCategories(prev => [...prev, newCategory]);
    };

    const handleCategoryDeleted = (categoryId) => {
      setLocalCategories(prev => prev.filter(cat => 
        (cat.categoryId || cat.CategoryId) !== categoryId
      ));
    };

    connection.on("CategoriesReordered", handleCategoriesReordered);
    connection.on("ChatsReordered", handleChatsReordered);
    connection.on("ChatCreated", handleChatCreated);
    connection.on("ChatDeleted", handleChatDeleted);
    connection.on("CategoryCreated", handleCategoryCreated);
    connection.on("CategoryDeleted", handleCategoryDeleted);

    const handleCategoryUpdated = (updatedCategory) => {
      setLocalCategories((prev) =>
        prev.map((cat) => {
          const catId = cat.categoryId ?? cat.CategoryId;
          const updatedId = updatedCategory.categoryId ?? updatedCategory.CategoryId;
          if (String(catId) !== String(updatedId)) return cat;

          const isPrivate =
            updatedCategory.isPrivate !== undefined && updatedCategory.isPrivate !== null
              ? updatedCategory.isPrivate === true
              : updatedCategory.IsPrivate === true;

          return {
            ...cat,
            categoryName: updatedCategory.categoryName ?? updatedCategory.CategoryName ?? cat.categoryName,
            CategoryName: updatedCategory.categoryName ?? updatedCategory.CategoryName ?? cat.CategoryName,
            isPrivate,
            IsPrivate: isPrivate,
            allowedRoleIds: updatedCategory.allowedRoleIds ?? updatedCategory.AllowedRoleIds ?? cat.allowedRoleIds,
            allowedUserIds: updatedCategory.allowedUserIds ?? updatedCategory.AllowedUserIds ?? cat.allowedUserIds,
          };
        })
      );
    };

    const handleChatUpdated = (updatedChat) => {
      const chatId = updatedChat.chatId ?? updatedChat.ChatId;
      const isPrivate =
        updatedChat.isPrivate !== undefined && updatedChat.isPrivate !== null
          ? updatedChat.isPrivate === true
          : updatedChat.IsPrivate !== undefined && updatedChat.IsPrivate !== null
            ? updatedChat.IsPrivate === true
            : undefined;

      setLocalCategories((prev) =>
        prev.map((cat) => ({
          ...cat,
          chats: (cat.chats || cat.Chats || []).map((chat) => {
            if (String(chat.chatId ?? chat.ChatId) !== String(chatId)) return chat;
            return {
              ...chat,
              name: updatedChat.name ?? updatedChat.Name ?? chat.name,
              isPrivate: isPrivate ?? chat.isPrivate ?? chat.IsPrivate ?? false,
              IsPrivate: isPrivate ?? chat.IsPrivate ?? chat.isPrivate ?? false,
              members: updatedChat.members ?? updatedChat.Members ?? chat.members ?? chat.Members,
            };
          }),
        }))
      );
    };

    connection.on("CategoryUpdated", handleCategoryUpdated);
    connection.on("ChatUpdated", handleChatUpdated);

    return () => {
      connection.off("CategoriesReordered", handleCategoriesReordered);
      connection.off("ChatsReordered", handleChatsReordered);
      connection.off("ChatCreated", handleChatCreated);
      connection.off("ChatDeleted", handleChatDeleted);
      connection.off("CategoryCreated", handleCategoryCreated);
      connection.off("CategoryDeleted", handleCategoryDeleted);
      connection.off("CategoryUpdated", handleCategoryUpdated);
      connection.off("ChatUpdated", handleChatUpdated);
    };
  }, [connection?.state, onCategoriesReordered, onChatsReordered, userId]);

  const handleChatClick = (channel) => {
    if (onChatClick) {
      const channelType = getChannelTypeValue(channel);
      onChatClick(
        channel.chatId || channel.ChatId,
        channel.name || channel.Name || channel.groupName,
        channelType
      );
    }
  };

  const handleAddChannel = (categoryId) => {
    if (onAddChannel) {
      onAddChannel(categoryId);
    }
  };

  const handleChannelContextMenu = (e, channel, category) => {
    if (onChannelContextMenu) {
      onChannelContextMenu(e, channel, category);
    }
  };

  const handleChannelSettings = (channel) => {
    if (onChannelSettings) {
      onChannelSettings(channel);
    }
  };

  const handleCategoryContextMenu = (e, category) => {
    if (onCategoryContextMenu) {
      onCategoryContextMenu(e, category);
    }
  };

  const selectedChatId =
    selectedChat?.chatId || selectedChat?.ChatId || selectedChat?.chat_id || null;

  const isChannelActive = (channel) => {
    const channelId = channel.chatId || channel.ChatId || channel.chat_id;
    if (!channelId || !selectedChatId) return false;
    return String(selectedChatId) === String(channelId);
  };

  const listRef = useRef(null);

  const categoryHasActiveChannel = useCallback(
    (category) => {
      if (!selectedChatId || !category?.chats?.length) return false;
      return category.chats.some((ch) => {
        const id = ch.chatId || ch.ChatId || ch.chat_id;
        return id != null && String(id) === String(selectedChatId);
      });
    },
    [selectedChatId]
  );

  const handleDragEnd = useCallback(async (result) => {
    console.log('handleDragEnd called:', result);
    
    if (!canManageChannels) {
      return;
    }

    if (!result.destination || !connection || connection.state !== 'Connected') {
      console.log('No destination or connection, returning. Connection state:', connection?.state);
      return;
    }

    if (result.reason !== 'DROP') {
      console.log('Not a drop operation, ignoring');
      return;
    }

    const { source, destination, type } = result;
    console.log('Drag operation:', { source, destination, type });

    try {
      if (type === 'CATEGORY') {
        console.log('Moving category');
        
        const regularCategories = localCategories.filter(cat => {
          const id = cat.categoryId || cat.CategoryId;
          return id !== null && id !== undefined;
        });

        console.log('Checking indices:', {
          sourceIndex: source.index,
          destinationIndex: destination.index,
          regularCategoriesLength: regularCategories.length
        });
        
        if (source.index >= regularCategories.length || destination.index >= regularCategories.length) {
          console.log('Invalid indices, returning');
          return;
        }

        console.log('Regular categories:', regularCategories.map(cat => ({ id: cat.categoryId || cat.CategoryId, name: cat.categoryName || cat.CategoryName })));
        console.log('Source index:', source.index, 'Destination index:', destination.index);
        console.log('Regular categories length:', regularCategories.length);
        console.log('All localCategories:', localCategories.map(cat => ({ 
          id: cat.categoryId || cat.CategoryId, 
          name: cat.categoryName || cat.CategoryName,
          isNull: (cat.categoryId || cat.CategoryId) === null || (cat.categoryId || cat.CategoryId) === undefined
        })));

        const newCategories = reorderCategories(
          regularCategories,
          source.index,
          destination.index
        );

        const nullCategories = localCategories.filter(cat => {
          const id = cat.categoryId || cat.CategoryId;
          return id === null || id === undefined;
        });

        const finalCategories = [...nullCategories, ...newCategories];

        console.log('Setting local categories for category move:', finalCategories);
        setLocalCategories(finalCategories);

        const movedCategory = regularCategories[source.index];
        console.log('Invoking MoveCategory with:', { 
          serverId, 
          categoryId: movedCategory.categoryId || movedCategory.CategoryId, 
          newPosition: destination.index 
        });
        
        await connection.invoke("MoveCategory", 
          serverId,
          movedCategory.categoryId || movedCategory.CategoryId,
          destination.index
        );
        
        console.log('MoveCategory completed successfully');
      }
      else if (type === 'CHAT') {
        console.log('Moving chat');
        
        const sourceId = source.droppableId === 'category-null' ? null : 
          source.droppableId.replace('category-', '');
        const targetId = destination.droppableId === 'category-null' ? null :
          destination.droppableId.replace('category-', '');

        const updatedCategories = moveChatBetweenCategories(
          localCategories,
          source,
          destination
        );

        console.log('Setting local categories for chat move:', updatedCategories);
        setLocalCategories(updatedCategories);

        const chatId = result.draggableId.replace('chat-', '');
        console.log('Invoking MoveChat with:', { 
          serverId, 
          chatId, 
          sourceId, 
          targetId, 
          newPosition: destination.index 
        });
        
        await connection.invoke("MoveChat",
          serverId,
          chatId,
          sourceId === 'null' || sourceId === 'undefined' ? null : sourceId,
          targetId === 'null' || targetId === 'undefined' ? null : targetId,
          destination.index
        );
        
        console.log('MoveChat completed successfully');
      }
      else if (type === 'VOICE_PARTICIPANT') {
        console.log('Moving voice participant');
        
        // Извлекаем userId и sourceChannelId из draggableId
        // Формат: voice-participant__{userId}__from__{sourceChannelId}
        const prefix = 'voice-participant__';
        const mid = '__from__';
        if (!result.draggableId.startsWith(prefix) || !result.draggableId.includes(mid)) {
          console.error('Invalid participant draggableId format:', result.draggableId);
          return;
        }

        const withoutPrefix = result.draggableId.slice(prefix.length);
        const [userId, sourceChannelId] = withoutPrefix.split(mid);
        if (!userId || !sourceChannelId) {
          console.error('Invalid participant draggableId parts:', { userId, sourceChannelId, draggableId: result.draggableId });
          return;
        }

        const targetChannelId = destination.droppableId.replace('voice-channel-', '');
        
        // Если перетаскиваем в тот же канал, ничего не делаем
        if (sourceChannelId === targetChannelId) {
          console.log('Participant already in target channel');
          return;
        }
        
        console.log('Moving participant:', { userId, sourceChannelId, targetChannelId });

        const targetChannelInfo = findChannelInCategories(localCategories, targetChannelId);
        const targetCategory = targetChannelInfo?.category;
        const channelMeta = targetChannelInfo
          ? {
              channelName: getChannelDisplayName(targetChannelInfo.channel),
              categoryId: targetCategory?.categoryId ?? targetCategory?.CategoryId ?? null,
              categoryName: targetCategory?.categoryName ?? targetCategory?.CategoryName ?? null,
              categoryOrder: targetCategory?.categoryOrder ?? targetCategory?.CategoryOrder ?? null,
              chatOrder: targetChannelInfo.chatOrder,
            }
          : null;
        
        try {
          await voiceChannelService.switchUserToChannel(userId, targetChannelId, channelMeta);
          console.log('Participant moved successfully');
        } catch (error) {
          console.error('Failed to move participant:', error);
          appToast.alert(`Ошибка переключения пользователя: ${error.message}`);
        }
      }
    } catch (error) {
      console.error('Move operation failed:', error);
      appToast.alert(`Ошибка перемещения: ${error.message}`);
    }
  }, [localCategories, connection, serverId, canManageChannels]);

  const uncategorizedChannels = displayCategories.find(cat => 
    cat.categoryId === null
  )?.chats || [];


  const sortedCategories = displayCategories
    .filter(cat => cat.categoryId !== null)
    .sort((a, b) => (a.categoryOrder || a.CategoryOrder) - (b.categoryOrder || b.CategoryOrder));

  return (
    <DragDropContext onDragEnd={handleDragEnd}>
      <Droppable 
        droppableId="categories"
        direction="vertical"
        type="CATEGORY"
        isDropDisabled={false}
      >
        {(provided, snapshot) => (
          <div 
            {...provided.droppableProps}
            ref={(el) => {
              provided.innerRef(el);
              listRef.current = el;
            }}
            className={`categories-list ${snapshot.isDraggingOver ? 'dragging-over' : ''}`}
            onContextMenu={(e) => {
              if (!onEmptySpaceContextMenu) return;
              if (
                !e.target.closest('.category-item') &&
                !e.target.closest('.channel-item') &&
                !e.target.closest('.event-sidebar-item')
              ) {
                e.preventDefault();
                onEmptySpaceContextMenu(e);
              }
            }}
          >
            <Droppable
              droppableId="category-null"
              type="CHAT"
            >
              {(provided, snapshot) => (
                <div
                  ref={provided.innerRef}
                  {...provided.droppableProps}
                  className={`uncategorized-channels ${snapshot.isDraggingOver ? 'dragging-over' : ''}`}
                  data-active={
                    uncategorizedChannels.some((ch) => isChannelActive(ch)) ? '' : undefined
                  }
                >
                  <button
                    type="button"
                    className={`channel-item categories-events-entry ${
                      upcomingEvents.some((e) => String(e.eventId) === String(selectedEventId))
                        ? 'active'
                        : ''
                    }`}
                    onClick={() => onEventsHeaderClick?.()}
                  >
                    <span className="channel-icon" aria-hidden="true">
                      <EventAvailableOutlinedIcon sx={{ fontSize: 16, width: 16, height: 16 }} />
                    </span>
                    <span className="channel-name">События</span>
                    {upcomingEvents.length > 0 && (
                      <span className="channel-unread-badge">{upcomingEvents.length}</span>
                    )}
                  </button>

                  {upcomingEvents.map((event) => (
                    <EventSidebarItem
                      key={`event-${event.eventId}`}
                      event={event}
                      isActive={String(selectedEventId) === String(event.eventId)}
                      onClick={onEventClick}
                    />
                  ))}

                  {uncategorizedChannels.map((channel, index) => {
                    const channelId = channel.chatId || channel.ChatId;
                    const unreadCount = unreadCountByChat[channelId] || 0;
                    return (
                      <ChannelItem
                        key={channel.chatId || channel.ChatId}
                        channel={channel}
                        index={index}
                        unreadCount={unreadCount}
                        isActive={isChannelActive(channel)}
                        onClick={handleChatClick}
                        onContextMenu={onChannelContextMenu
                          ? (e) => handleChannelContextMenu(e, channel, { categoryId: null, categoryName: null })
                          : undefined}
                        onSettings={onChannelSettings ? handleChannelSettings : undefined}
                        isDragDisabled={!canManageChannels || channel.isCallOnlyChannel}
                        userId={userId}
                        userName={userName}
                      />
                    );
                  })}
                  {provided.placeholder}
                </div>
              )}
            </Droppable>

            {sortedCategories
              .filter(category => category.categoryId !== null)
              .map((category, index) => {
              const categoryId = category.categoryId || category.CategoryId;
              const chats = category.chats || [];
              return (
              <CategoryItem
                key={categoryId}
                category={category}
                index={index}
                onAddChannel={canManageChannels ? handleAddChannel : undefined}
                onCategoryContextMenu={onCategoryContextMenu ? handleCategoryContextMenu : undefined}
                isDragDisabled={!canManageChannels}
                hasActiveChannel={categoryHasActiveChannel(category)}
              >
                {chats.length > 0 ? (
                  chats.map((channel, channelIndex) => {
                    const channelId = channel.chatId || channel.ChatId;
                    const unreadCount = unreadCountByChat[channelId] || 0;
                    return (
                    <ChannelItem
                      key={channel.chatId || channel.ChatId}
                      channel={channel}
                      index={channelIndex}
                      unreadCount={unreadCount}
                      isActive={isChannelActive(channel)}
                      onClick={handleChatClick}
                      onContextMenu={onChannelContextMenu
                        ? (e) => handleChannelContextMenu(e, channel, category)
                        : undefined}
                      onSettings={onChannelSettings && !channel.isCallOnlyChannel ? handleChannelSettings : undefined}
                      isDragDisabled={!canManageChannels || channel.isCallOnlyChannel}
                      userId={userId}
                      userName={userName}
                    />
                    );
                  })
                ) : (
                  <div className="no-channels">
                    <p>Нет каналов в этой категории</p>
                  </div>
                )}
              </CategoryItem>
            );
            }) || (
              <div className="no-categories">
                <p>Нет категорий</p>
              </div>
            )}
            {provided.placeholder}
          </div>
        )}
      </Droppable>
    </DragDropContext>
  );
};

export default CategoriesList;
