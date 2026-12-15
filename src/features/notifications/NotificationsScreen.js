import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  RefreshControl,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { useAuthStore } from '../../state/stores/authStore';
import { teamService } from '../../services/teamService';

function formatRelativeTime(isoDate) {
  if (!isoDate) return 'Just now';
  const diffMs = Date.now() - new Date(isoDate).getTime();
  const mins = Math.max(0, Math.floor(diffMs / 60000));
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export default function NotificationsScreen() {
  const navigation = useNavigation();
  const userId = useAuthStore((state) => state.accountData?.id || null);

  const [filter, setFilter] = useState('All');
  const [invites, setInvites] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [respondingTeamId, setRespondingTeamId] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');

  const loadNotifications = useCallback(async (isRefresh = false) => {
    if (!userId) {
      setInvites([]);
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    if (isRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    setErrorMessage('');

    try {
      const pending = await teamService.getPendingInvites(userId);
      setInvites(Array.isArray(pending) ? pending : []);
    } catch (err) {
      console.error('Failed to load notifications:', err);
      setErrorMessage('Unable to load notifications right now.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [userId]);

  useFocusEffect(
    useCallback(() => {
      loadNotifications(false);
    }, [loadNotifications])
  );

  const handleRespondInvite = async (invite, status) => {
    if (!userId || respondingTeamId) return;
    setRespondingTeamId(invite.teamId);

    try {
      const result = await teamService.respondToInvite(invite.teamId, userId, status);
      if (!result?.success) {
        Alert.alert('Error', result?.error || 'Could not update invitation.');
        return;
      }

      setInvites((prev) => prev.filter((item) => item.id !== invite.id));
      Alert.alert(
        status === 'accepted' ? 'Joined Team' : 'Invitation Declined',
        status === 'accepted'
          ? `You are now a member of ${invite.teamName}.`
          : `You declined the invitation from ${invite.teamName}.`
      );
    } catch (err) {
      console.error('Failed to respond to team invite:', err);
      Alert.alert('Error', 'Unable to respond to invitation.');
    } finally {
      setRespondingTeamId(null);
    }
  };

  const visibleInvites = filter === 'Matches' ? [] : invites;

  const renderInviteCard = (invite) => {
    const isBusy = respondingTeamId === invite.teamId;

    return (
      <View
        key={invite.id}
        className="flex-row p-4 border-b border-[#222222] bg-[#0d1f13]"
      >
        <Image
          source={{ uri: invite.teamLogo }}
          className="w-12 h-12 rounded-full mr-3 bg-[#1a1a1a]"
        />

        <View className="flex-1 justify-center">
          <View className="flex-row items-center justify-between mb-1">
            <Text className="text-sm font-bold text-white flex-1 mr-2">
              Team Invitation
            </Text>
            <Text className="text-[11px] text-[#888888]">
              {formatRelativeTime(invite.createdAt)}
            </Text>
          </View>

          <Text className="text-xs text-[#cccccc] leading-5">
            <Text className="font-semibold text-white">{invite.invitedByName}</Text>
            {' invited you to join '}
            <Text className="font-semibold text-[#23c55e]">{invite.teamName}</Text>
            {invite.role ? ` as ${invite.role}` : ''}.
          </Text>

          {invite.teamLocation ? (
            <Text className="text-[11px] text-[#888888] mt-1">
              {invite.teamLocation}
            </Text>
          ) : null}

          <View className="flex-row mt-3 gap-2">
            <TouchableOpacity
              disabled={isBusy}
              onPress={() => handleRespondInvite(invite, 'accepted')}
              className="bg-[#23c55e] py-2 px-4 rounded-lg flex-1 items-center"
            >
              {isBusy ? (
                <ActivityIndicator size="small" color="#000" />
              ) : (
                <Text className="text-black font-bold text-xs">Accept</Text>
              )}
            </TouchableOpacity>
            <TouchableOpacity
              disabled={isBusy}
              onPress={() => handleRespondInvite(invite, 'rejected')}
              className="border border-[#333333] bg-[#161616] py-2 px-4 rounded-lg flex-1 items-center"
            >
              <Text className="text-[#cccccc] font-bold text-xs">Decline</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  };

  return (
    <SafeAreaView className="flex-1 bg-[#0a0a0a]">
      {/* Header */}
      <View className="flex-row items-center justify-between px-4 py-4">
        <View className="flex-row items-center">
          <TouchableOpacity onPress={() => navigation.goBack()} className="mr-4">
            <Feather name="arrow-left" size={24} color="#ffffff" />
          </TouchableOpacity>
          <Text className="text-2xl font-bold text-white">Notifications</Text>
        </View>
        <TouchableOpacity onPress={() => loadNotifications(true)}>
          <Text className="text-[#23c55e] text-[13px] font-semibold">Refresh</Text>
        </TouchableOpacity>
      </View>

      {/* Filter Tabs */}
      <View className="flex-row px-4 mb-2 border-b border-[#222222]">
        {['All', 'Teams', 'Matches'].map((f) => (
          <TouchableOpacity
            key={f}
            className={`py-[10px] mr-6 ${filter === f ? 'border-b-2 border-[#23c55e]' : ''}`}
            onPress={() => setFilter(f)}
          >
            <Text className={`text-sm font-semibold ${filter === f ? 'text-[#23c55e]' : 'text-[#888888]'}`}>
              {f}
              {f === 'Teams' && invites.length > 0 ? ` (${invites.length})` : ''}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      <ScrollView
        contentContainerClassName="flex-grow pb-10"
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => loadNotifications(true)}
            tintColor="#23c55e"
          />
        }
      >
        {isLoading ? (
          <View className="flex-1 justify-center items-center py-20">
            <ActivityIndicator size="large" color="#23c55e" />
            <Text className="text-[#888888] text-xs mt-3">Loading notifications...</Text>
          </View>
        ) : errorMessage ? (
          <View className="flex-1 justify-center items-center px-6 py-20">
            <Feather name="alert-circle" size={32} color="#ef4444" />
            <Text className="text-white text-sm font-semibold mt-3">{errorMessage}</Text>
            <TouchableOpacity
              onPress={() => loadNotifications(false)}
              className="mt-4 bg-[#1a1a1a] border border-[#333] px-4 py-2 rounded-lg"
            >
              <Text className="text-[#23c55e] text-xs font-bold">Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : visibleInvites.length > 0 ? (
          visibleInvites.map(renderInviteCard)
        ) : (
          <View className="flex-1 justify-center items-center px-8 py-24">
            <View className="w-14 h-14 rounded-full bg-[#161616] border border-[#262626] items-center justify-center mb-4">
              <Feather name="bell-off" size={24} color="#888888" />
            </View>
            <Text className="text-white text-base font-bold mb-1">No Notifications</Text>
            <Text className="text-[#888888] text-xs text-center leading-5">
              {filter === 'Matches'
                ? 'Match updates will appear here once live match notifications are connected.'
                : 'You have no pending team invitations right now.'}
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}
