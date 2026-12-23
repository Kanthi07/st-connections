import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Image,
  ActivityIndicator,
  RefreshControl,
  BackHandler,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather, MaterialCommunityIcons, Ionicons } from '@expo/vector-icons';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { useAuthStore } from '../../state/stores/authStore.js';
import { useMatches } from '../../state/context/MatchContext.js';
import { playerService } from '../../services/playerService.js';
import { teamService } from '../../services/teamService.js';
import { tournamentService } from '../../services/tournamentService.js';
import { buildTeamOverviewData } from '../../services/teamStatsService.js';
import TeamQrInviteModal from '../../shared/components/TeamQrInviteModal.js';

const SECTION_FILTERS = [
  { key: 'ALL', label: 'All' },
  { key: 'STATS', label: 'Stats' },
  { key: 'PLAYERS', label: 'Players' },
  { key: 'MATCHES', label: 'Matches' },
  { key: 'TOURNAMENTS', label: 'Tournaments' },
];

function formatShortDate(dateValue) {
  if (!dateValue) return '';
  const dt = new Date(dateValue);
  if (Number.isNaN(dt.getTime())) return String(dateValue);
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

export default function TeamDetailScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const authUserId = useAuthStore((state) => state.accountData?.id || null);
  const { matches = [] } = useMatches() || {};

  const routeTeamId = route.params?.teamId || route.params?.initialTeam?.id || null;
  const initialTeam = route.params?.initialTeam || null;

  const [currentUserId, setCurrentUserId] = useState(authUserId);
  const [team, setTeam] = useState(initialTeam);
  const [tournaments, setTournaments] = useState([]);
  const [activeFilter, setActiveFilter] = useState('ALL');
  const [isLoading, setIsLoading] = useState(!initialTeam);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showQrInviteModal, setShowQrInviteModal] = useState(false);

  const handleBack = useCallback(() => {
    const returnDest = route.params?.returnDestination;
    if (returnDest === 'Profile') {
      navigation.navigate('MainTabs', { screen: 'Profile' });
    } else if (returnDest === 'MyTeams') {
      navigation.navigate('MyTeams', {
        returnDestination: route.params?.parentReturnDestination || 'Create',
      });
    } else if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('MyTeams', {
        returnDestination: route.params?.parentReturnDestination || 'Create',
      });
    }
  }, [navigation, route.params?.returnDestination, route.params?.parentReturnDestination]);

  const loadTeamDetails = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) {
        setIsRefreshing(true);
      } else if (!initialTeam) {
        setIsLoading(true);
      }
      setErrorMessage('');

      try {
        const [user, fetchedTeam, allTournaments] = await Promise.all([
          playerService.getCurrentUser().catch(() => null),
          routeTeamId ? teamService.getTeam(routeTeamId).catch(() => null) : Promise.resolve(null),
          tournamentService.getAllTournaments().catch(() => []),
        ]);

        const resolvedUserId = user?.id || user?.playerId || authUserId || null;
        setCurrentUserId(resolvedUserId);

        if (fetchedTeam) {
          setTeam(fetchedTeam);
        } else if (!initialTeam) {
          setErrorMessage('Team details could not be found.');
        }

        setTournaments(Array.isArray(allTournaments) ? allTournaments : []);
      } catch (err) {
        console.error('Failed to load Team Detail:', err);
        if (!initialTeam) {
          setErrorMessage('Unable to load team details right now.');
        }
      } finally {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [routeTeamId, authUserId, initialTeam]
  );

  useFocusEffect(
    useCallback(() => {
      loadTeamDetails(false);

      const onBackPress = () => {
        handleBack();
        return true;
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, [loadTeamDetails, handleBack])
  );

  const { acceptedPlayers, pendingPlayers, captainMember, userRoleLabel } = useMemo(() => {
    const members = Array.isArray(team?.members) ? team.members : [];
    const accepted = members.filter((m) => (m.status || 'accepted') === 'accepted');
    const pending = members.filter((m) => m.status === 'pending');

    const sortedAccepted = [...accepted].sort((a, b) => {
      const aCap = a.isCaptain || a.playerId === team?.captainId ? 1 : 0;
      const bCap = b.isCaptain || b.playerId === team?.captainId ? 1 : 0;
      if (aCap !== bCap) return bCap - aCap;
      return String(a.name || '').localeCompare(String(b.name || ''));
    });

    const captain =
      sortedAccepted.find((m) => m.isCaptain || m.playerId === team?.captainId) || null;

    const isCapOrOwner =
      Boolean(currentUserId && team) &&
      (team.ownerId === currentUserId ||
        team.captainId === currentUserId ||
        Boolean(
          captain && (captain.playerId === currentUserId || captain.id === currentUserId)
        ));

    const isMember =
      isCapOrOwner ||
      Boolean(
        currentUserId &&
          sortedAccepted.some((m) => m.playerId === currentUserId || m.id === currentUserId)
      );

    return {
      acceptedPlayers: sortedAccepted,
      pendingPlayers: pending,
      captainMember: captain,
      userRoleLabel: isCapOrOwner ? 'Captain' : isMember ? 'Player' : 'Squad View',
    };
  }, [team, currentUserId]);

  const overview = useMemo(
    () => buildTeamOverviewData(team, matches, tournaments),
    [team, matches, tournaments]
  );

  const showSection = (key) => activeFilter === 'ALL' || activeFilter === key;

  const renderSectionHeader = (title, iconName, rightBadge = null) => (
    <View className="flex-row items-center justify-between mb-3">
      <View className="flex-row items-center">
        <MaterialCommunityIcons name={iconName} size={18} color="#23c55e" />
        <Text className="text-white text-base font-bold ml-2">{title}</Text>
      </View>
      {Boolean(rightBadge) && (
        <View className="bg-[#161616] border border-[#262626] px-2.5 py-0.5 rounded-full">
          <Text className="text-[#888888] text-[11px] font-bold">{rightBadge}</Text>
        </View>
      )}
    </View>
  );

  const renderMatchCard = (m) => {
    const isCompleted = m.category === 'completed';
    const isLive = m.category === 'live';

    let badgeLabel = 'UPCOMING';
    let badgeClasses = 'bg-[#3498db]/15 border-[#3498db]/40 text-[#3498db]';
    if (isLive) {
      badgeLabel = 'LIVE';
      badgeClasses = 'bg-[#e74c3c]/20 border-[#e74c3c]/50 text-[#e74c3c]';
    } else if (isCompleted && m.outcome === 'W') {
      badgeLabel = 'WON';
      badgeClasses = 'bg-[#23c55e]/15 border-[#23c55e]/50 text-[#23c55e]';
    } else if (isCompleted && m.outcome === 'L') {
      badgeLabel = 'LOST';
      badgeClasses = 'bg-[#e74c3c]/15 border-[#e74c3c]/40 text-[#e74c3c]';
    } else if (isCompleted) {
      badgeLabel = 'COMPLETED';
      badgeClasses = 'bg-[#f1c40f]/15 border-[#f1c40f]/40 text-[#f1c40f]';
    }

    const canPress = m.canOpenScoring || Boolean(m.tournamentId);

    const handleMatchPress = () => {
      if (m.canOpenScoring) {
        navigation.navigate('LiveScoring', { matchId: m.id });
      } else if (m.tournamentId) {
        navigation.navigate('TournamentDetail', {
          tournamentId: m.tournamentId,
          initialTab: 'FIXTURES',
          returnDestination: 'TeamDetail',
          teamId: team?.id,
        });
      }
    };

    return (
      <TouchableOpacity
        key={m.id}
        activeOpacity={canPress ? 0.75 : 1}
        disabled={!canPress}
        onPress={handleMatchPress}
        className="bg-[#121212] border border-[#222222] rounded-2xl p-4 mb-3"
      >
        <View className="flex-row items-center justify-between mb-3">
          <Text className="text-[#888888] text-[11px] font-semibold flex-1 mr-2" numberOfLines={1}>
            {m.tournamentName ? `${m.tournamentName} • ${m.format}` : `${m.format} Match`}
          </Text>
          <View className={`px-2.5 py-0.5 rounded-full border ${badgeClasses.split(' ').slice(0, 2).join(' ')}`}>
            <Text className={`text-[10px] font-bold ${badgeClasses.split(' ')[2]}`}>
              {badgeLabel}
            </Text>
          </View>
        </View>

        <View className="flex-row items-center justify-between mb-3">
          <View className="flex-1 pr-2">
            <Text className="text-white text-sm font-bold" numberOfLines={1}>
              {m.teamA}
            </Text>
            <Text className="text-white text-base font-extrabold mt-0.5">
              {m.scoreA}
              {Boolean(m.oversA) ? (
                <Text className="text-[#888888] text-[11px] font-normal"> ({m.oversA})</Text>
              ) : null}
            </Text>
          </View>

          <Text className="text-[#666666] text-xs font-bold px-2">VS</Text>

          <View className="flex-1 pl-2 items-end">
            <Text className="text-white text-sm font-bold text-right" numberOfLines={1}>
              {m.teamB}
            </Text>
            <Text className="text-white text-base font-extrabold mt-0.5">
              {m.scoreB}
              {Boolean(m.oversB) ? (
                <Text className="text-[#888888] text-[11px] font-normal"> ({m.oversB})</Text>
              ) : null}
            </Text>
          </View>
        </View>

        {Boolean(m.resultText) && (
          <Text className="text-[#23c55e] text-xs font-semibold mb-2.5" numberOfLines={2}>
            {m.resultText}
          </Text>
        )}

        <View className="flex-row items-center justify-between pt-2.5 border-t border-[#1e1e1e]">
          <View className="flex-row items-center flex-1 mr-2">
            <Feather name="map-pin" size={11} color="#888888" />
            <Text className="text-[#888888] text-[11px] ml-1.5 flex-shrink" numberOfLines={1}>
              {m.ground}
            </Text>
          </View>
          <View className="flex-row items-center">
            <Feather name="calendar" size={11} color="#888888" />
            <Text className="text-[#888888] text-[11px] ml-1.5">
              {m.time ? `${m.date} • ${m.time}` : m.date}
            </Text>
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  if (isLoading) {
    return (
      <SafeAreaView className="flex-1 bg-[#0a0a0a] justify-center items-center">
        <ActivityIndicator size="large" color="#23c55e" />
        <Text className="text-[#888888] text-xs mt-3">Loading team details...</Text>
      </SafeAreaView>
    );
  }

  if (errorMessage || !team) {
    return (
      <SafeAreaView className="flex-1 bg-[#0a0a0a]">
        <View className="flex-row items-center px-4 py-3 border-b border-[#222222]">
          <TouchableOpacity onPress={handleBack} className="p-1 mr-3">
            <Feather name="arrow-left" size={22} color="#ffffff" />
          </TouchableOpacity>
          <Text className="text-white text-lg font-bold">Team Details</Text>
        </View>
        <View className="flex-1 justify-center items-center px-6">
          <Feather name="alert-circle" size={34} color="#ef4444" />
          <Text className="text-white text-base font-bold mt-3 text-center">
            {errorMessage || 'Team not found'}
          </Text>
          <TouchableOpacity
            onPress={() => loadTeamDetails(false)}
            className="mt-4 bg-[#161616] border border-[#2a2a2a] px-5 py-2.5 rounded-xl"
          >
            <Text className="text-[#23c55e] text-xs font-bold">Retry</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const initials = (team.shortName || team.name || 'TM').slice(0, 2).toUpperCase();
  const isUserCaptain = userRoleLabel === 'Captain';

  return (
    <SafeAreaView className="flex-1 bg-[#0a0a0a]">
      {/* Top Navigation Bar */}
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-[#222222]">
        <View className="flex-row items-center flex-1 mr-2">
          <TouchableOpacity onPress={handleBack} className="p-1 mr-3">
            <Feather name="arrow-left" size={22} color="#ffffff" />
          </TouchableOpacity>
          <Text className="text-white text-lg font-bold flex-1" numberOfLines={1}>
            {team.name}
          </Text>
        </View>

        <View className="flex-row items-center gap-2">
          {Boolean(isUserCaptain) && (
            <TouchableOpacity
              onPress={() => setShowQrInviteModal(true)}
              className="bg-[#1c2920] border border-[#23c55e] px-3 py-1.5 rounded-xl flex-row items-center"
            >
              <MaterialCommunityIcons name="qrcode" size={14} color="#23c55e" />
              <Text className="text-[#23c55e] text-xs font-bold ml-1.5">Team QR</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            onPress={() => loadTeamDetails(true)}
            className="bg-[#161616] border border-[#262626] px-3 py-1.5 rounded-xl flex-row items-center"
          >
            <Feather name="refresh-cw" size={13} color="#23c55e" />
            <Text className="text-[#23c55e] text-xs font-semibold ml-1.5">Refresh</Text>
          </TouchableOpacity>
        </View>
      </View>

      <ScrollView
        contentContainerClassName="px-4 pt-4 pb-12"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => loadTeamDetails(true)}
            tintColor="#23c55e"
          />
        }
      >
        {/* ============================================================ */}
        {/* 1. TEAM HEADER – Identity & Basic Information                */}
        {/* ============================================================ */}
        <View className="bg-[#121212] border border-[#222222] rounded-2xl p-4 mb-4">
          <View className="flex-row items-start">
            {Boolean(team.logo) ? (
              <Image
                source={{ uri: team.logo }}
                className="w-16 h-16 rounded-full bg-[#1a1a1a] border border-[#23c55e]/40 mr-3.5"
              />
            ) : (
              <View className="w-16 h-16 rounded-full bg-[#1a1a1a] border border-[#23c55e]/40 items-center justify-center mr-3.5">
                <Text className="text-[#23c55e] text-lg font-bold">{initials}</Text>
              </View>
            )}

            <View className="flex-1">
              <View className="flex-row items-center flex-wrap">
                <Text className="text-white text-lg font-extrabold mr-2">{team.name}</Text>
                {Boolean(team.shortName) && (
                  <View className="bg-[#1a1a1a] border border-[#2a2a2a] px-2 py-0.5 rounded">
                    <Text className="text-[#888888] text-[10px] font-bold">{team.shortName}</Text>
                  </View>
                )}
              </View>

              <View className="flex-row items-center flex-wrap gap-1.5 mt-2">
                <View
                  className={`px-2.5 py-0.5 rounded-full border ${
                    isUserCaptain
                      ? 'bg-[#23c55e]/15 border-[#23c55e]/50'
                      : 'bg-[#1a1a1a] border-[#2e2e2e]'
                  }`}
                >
                  <Text
                    className={`text-[10px] font-bold ${
                      isUserCaptain ? 'text-[#23c55e]' : 'text-[#cccccc]'
                    }`}
                  >
                    {userRoleLabel}
                  </Text>
                </View>

                <View className="bg-[#1a1a1a] border border-[#2a2a2a] px-2.5 py-0.5 rounded-full flex-row items-center">
                  <MaterialCommunityIcons name="cricket" size={11} color="#23c55e" />
                  <Text className="text-[#cccccc] text-[10px] font-semibold ml-1">
                    {team.sport || 'Cricket'} • {team.teamType || 'Club'}
                  </Text>
                </View>
              </View>

              <View className="flex-row items-center mt-2">
                <Feather name="map-pin" size={12} color="#888888" />
                <Text className="text-[#888888] text-xs ml-1.5 flex-shrink" numberOfLines={1}>
                  {team.location || 'Local Ground'}
                </Text>
              </View>
            </View>
          </View>

          {Boolean(team.description) && (
            <Text className="text-[#bbbbbb] text-xs leading-5 mt-3 pt-3 border-t border-[#1e1e1e]">
              {team.description}
            </Text>
          )}

          <View className="flex-row items-center justify-between flex-wrap gap-2 mt-3 pt-3 border-t border-[#1e1e1e]">
            <View className="flex-row items-center">
              <Feather name="shield" size={12} color="#23c55e" />
              <Text className="text-[#888888] text-[11px] ml-1.5">
                Captain:{' '}
                <Text className="text-white font-semibold">
                  {captainMember?.name || 'Not assigned'}
                </Text>
              </Text>
            </View>

            <View className="flex-row items-center">
              <Feather name="users" size={12} color="#888888" />
              <Text className="text-[#888888] text-[11px] ml-1.5">
                {acceptedPlayers.length} Player{acceptedPlayers.length === 1 ? '' : 's'}
                {Boolean(team.createdAt) ? ` • Est. ${formatShortDate(team.createdAt)}` : ''}
              </Text>
            </View>
          </View>
        </View>

        {/* Section Filter Pills */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerClassName="pb-3 gap-2"
        >
          {SECTION_FILTERS.map((tab) => {
            const isActive = activeFilter === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                onPress={() => setActiveFilter(tab.key)}
                className={`px-3.5 py-1.5 rounded-full border ${
                  isActive
                    ? 'bg-[#23c55e] border-[#23c55e]'
                    : 'bg-[#121212] border-[#242424]'
                }`}
              >
                <Text
                  className={`text-xs font-bold ${isActive ? 'text-black' : 'text-[#aaaaaa]'}`}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {/* ============================================================ */}
        {/* 2. TEAM STATISTICS – Performance Overview                    */}
        {/* ============================================================ */}
        {showSection('STATS') && (
          <View className="mb-5 mt-1">
            {renderSectionHeader('Team Statistics', 'scoreboard-outline', `${overview.stats.played} Played`)}
            <View className="bg-[#121212] border border-[#222222] rounded-2xl p-4">
              <View className="flex-row justify-between mb-3">
                <View className="flex-1 bg-[#171717] border border-[#242424] rounded-xl p-3 mr-1.5 items-center">
                  <Text className="text-white text-lg font-extrabold">{overview.stats.played}</Text>
                  <Text className="text-[#888888] text-[10px] font-semibold mt-0.5">Matches</Text>
                </View>
                <View className="flex-1 bg-[#171717] border border-[#242424] rounded-xl p-3 mx-1 items-center">
                  <Text className="text-[#23c55e] text-lg font-extrabold">{overview.stats.wins}</Text>
                  <Text className="text-[#888888] text-[10px] font-semibold mt-0.5">Won</Text>
                </View>
                <View className="flex-1 bg-[#171717] border border-[#242424] rounded-xl p-3 mx-1 items-center">
                  <Text className="text-[#e74c3c] text-lg font-extrabold">{overview.stats.losses}</Text>
                  <Text className="text-[#888888] text-[10px] font-semibold mt-0.5">Lost</Text>
                </View>
                <View className="flex-1 bg-[#171717] border border-[#242424] rounded-xl p-3 ml-1.5 items-center">
                  <Text className="text-white text-lg font-extrabold">{overview.stats.winPercentage}</Text>
                  <Text className="text-[#888888] text-[10px] font-semibold mt-0.5">Win %</Text>
                </View>
              </View>

              <View className="flex-row justify-between pt-3 border-t border-[#1e1e1e]">
                <View className="items-center flex-1">
                  <Text className="text-[#888888] text-[10px]">Highest Total</Text>
                  <Text className="text-white text-sm font-bold mt-0.5">
                    {overview.stats.highestScore}
                  </Text>
                </View>
                <View className="items-center flex-1 border-x border-[#1e1e1e]">
                  <Text className="text-[#888888] text-[10px]">Avg Score</Text>
                  <Text className="text-white text-sm font-bold mt-0.5">
                    {overview.stats.averageScore}
                  </Text>
                </View>
                <View className="items-center flex-1">
                  <Text className="text-[#888888] text-[10px]">Ties / NR</Text>
                  <Text className="text-white text-sm font-bold mt-0.5">{overview.stats.ties}</Text>
                </View>
              </View>

              {overview.stats.recentForm.length > 0 ? (
                <View className="mt-3 pt-3 border-t border-[#1e1e1e] flex-row items-center justify-between">
                  <Text className="text-[#888888] text-[11px] font-semibold">Recent Form</Text>
                  <View className="flex-row items-center gap-1.5">
                    {overview.stats.recentForm.map((f) => {
                      const isW = f.result === 'W';
                      const isL = f.result === 'L';
                      return (
                        <View
                          key={f.id}
                          className={`w-6 h-6 rounded-full items-center justify-center border ${
                            isW
                              ? 'bg-[#23c55e]/15 border-[#23c55e]'
                              : isL
                              ? 'bg-[#e74c3c]/15 border-[#e74c3c]'
                              : 'bg-[#f1c40f]/15 border-[#f1c40f]'
                          }`}
                        >
                          <Text
                            className={`text-[10px] font-bold ${
                              isW ? 'text-[#23c55e]' : isL ? 'text-[#e74c3c]' : 'text-[#f1c40f]'
                            }`}
                          >
                            {f.result}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ) : (
                <Text className="text-[#666666] text-[11px] text-center mt-3 pt-2.5 border-t border-[#1e1e1e]">
                  Complete matches to build live team performance statistics.
                </Text>
              )}
            </View>
          </View>
        )}

        {/* ============================================================ */}
        {/* 3. PLAYERS – Complete Roster with Roles                      */}
        {/* ============================================================ */}
        {showSection('PLAYERS') && (
          <View className="mb-5">
            {renderSectionHeader('Players', 'account-group-outline', `${acceptedPlayers.length}`)}
            {acceptedPlayers.length > 0 ? (
              <View className="bg-[#121212] border border-[#222222] rounded-2xl overflow-hidden">
                {acceptedPlayers.map((member, idx) => {
                  const isCap = member.isCaptain || member.playerId === team.captainId;
                  const pId = member.playerId || member.id;
                  return (
                    <TouchableOpacity
                      key={pId || `member-${idx}`}
                      activeOpacity={0.75}
                      onPress={() => {
                        if (!pId) return;
                        navigation.navigate('MainTabs', {
                          screen: 'Profile',
                          params: {
                            userId: pId,
                            returnDestination: 'TeamDetail',
                            teamId: team.id,
                          },
                        });
                      }}
                      className={`flex-row items-center p-3.5 ${
                        idx !== acceptedPlayers.length - 1 ? 'border-b border-[#1e1e1e]' : ''
                      }`}
                    >
                      <Image
                        source={{
                          uri:
                            member.avatar ||
                            `https://ui-avatars.com/api/?name=${encodeURIComponent(
                              member.name || 'P'
                            )}&background=1e3a29&color=23c55e`,
                        }}
                        className="w-11 h-11 rounded-full bg-[#1a1a1a] mr-3"
                      />

                      <View className="flex-1 mr-2">
                        <View className="flex-row items-center flex-wrap">
                          <Text className="text-white text-sm font-bold mr-2" numberOfLines={1}>
                            {member.name}
                          </Text>
                          {Boolean(isCap) && (
                            <View className="bg-[#23c55e]/15 border border-[#23c55e]/50 px-2 py-0.5 rounded-full">
                              <Text className="text-[#23c55e] text-[9px] font-bold">CAPTAIN</Text>
                            </View>
                          )}
                        </View>

                        <Text className="text-[#23c55e] text-[11px] font-semibold mt-0.5">
                          {member.role || 'Player'}
                          {Boolean(member.style) ? ` • ${member.style}` : ''}
                        </Text>

                        <Text className="text-[#888888] text-[10px] mt-0.5" numberOfLines={1}>
                          {member.username ? `@${member.username.replace(/^@/, '')}` : 'Player'}
                          {Boolean(member.playerUid) ? ` • ${member.playerUid}` : ''}
                        </Text>
                      </View>

                      <Feather name="chevron-right" size={16} color="#666666" />
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : (
              <View className="bg-[#121212] border border-[#222222] rounded-2xl p-6 items-center">
                <MaterialCommunityIcons name="account-group-outline" size={26} color="#888888" />
                <Text className="text-white text-sm font-bold mt-2">No Active Players Yet</Text>
                <Text className="text-[#888888] text-xs text-center mt-1">
                  Invite or add squad members from the Create tab to build your roster.
                </Text>
              </View>
            )}

            {pendingPlayers.length > 0 && (
              <View className="mt-3 bg-[#121212] border border-[#222222] rounded-2xl p-3.5">
                <Text className="text-[#f1c40f] text-xs font-bold mb-2">
                  Pending Invitations ({pendingPlayers.length})
                </Text>
                {pendingPlayers.map((p, idx) => (
                  <View
                    key={p.playerId || `pending-${idx}`}
                    className={`flex-row items-center justify-between py-1.5 ${
                      idx !== pendingPlayers.length - 1 ? 'border-b border-[#1e1e1e]' : ''
                    }`}
                  >
                    <Text className="text-[#cccccc] text-xs font-semibold flex-1" numberOfLines={1}>
                      {p.name} {p.username ? `(@${p.username.replace(/^@/, '')})` : ''}
                    </Text>
                    <Text className="text-[#888888] text-[10px]">Awaiting response</Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        )}

        {/* ============================================================ */}
        {/* 4. MATCHES – Past and Upcoming Matches                       */}
        {/* ============================================================ */}
        {showSection('MATCHES') && (
          <View className="mb-5">
            {renderSectionHeader(
              'Matches',
              'cricket',
              `${overview.upcomingMatches.length + overview.pastMatches.length}`
            )}

            {overview.upcomingMatches.length > 0 && (
              <View className="mb-2">
                <Text className="text-[#888888] text-xs font-bold uppercase tracking-wider mb-2">
                  Live & Upcoming ({overview.upcomingMatches.length})
                </Text>
                {overview.upcomingMatches.map(renderMatchCard)}
              </View>
            )}

            {overview.pastMatches.length > 0 && (
              <View>
                <Text className="text-[#888888] text-xs font-bold uppercase tracking-wider mb-2">
                  Past Matches ({overview.pastMatches.length})
                </Text>
                {overview.pastMatches.map(renderMatchCard)}
              </View>
            )}

            {overview.upcomingMatches.length === 0 && overview.pastMatches.length === 0 && (
              <View className="bg-[#121212] border border-[#222222] rounded-2xl p-6 items-center">
                <MaterialCommunityIcons name="cricket" size={26} color="#888888" />
                <Text className="text-white text-sm font-bold mt-2">No Matches Recorded Yet</Text>
                <Text className="text-[#888888] text-xs text-center mt-1">
                  Upcoming fixtures and completed matches for {team.name} will appear here.
                </Text>
              </View>
            )}
          </View>
        )}

        {/* ============================================================ */}
        {/* 5. TOURNAMENTS – Tournament Participation                    */}
        {/* ============================================================ */}
        {showSection('TOURNAMENTS') && (
          <View className="mb-2">
            {renderSectionHeader(
              'Tournaments',
              'trophy-outline',
              `${overview.tournaments.length}`
            )}

            {overview.tournaments.length > 0 ? (
              overview.tournaments.map((t) => {
                const statusLower = String(t.status || '').toLowerCase();
                const statusLabel =
                  statusLower === 'in_progress'
                    ? 'Ongoing'
                    : statusLower === 'completed'
                    ? 'Completed'
                    : statusLower === 'open'
                    ? 'Open'
                    : 'Upcoming';

                return (
                  <TouchableOpacity
                    key={t.id}
                    activeOpacity={0.75}
                    onPress={() =>
                      navigation.navigate('TournamentDetail', {
                        tournamentId: t.id,
                        initialTab: 'STANDINGS',
                        returnDestination: 'TeamDetail',
                        teamId: team.id,
                      })
                    }
                    className="bg-[#121212] border border-[#222222] rounded-2xl p-4 mb-3"
                  >
                    <View className="flex-row items-center">
                      {Boolean(t.logo) ? (
                        <Image
                          source={{ uri: t.logo }}
                          className="w-11 h-11 rounded-xl bg-[#1a1a1a] mr-3"
                        />
                      ) : (
                        <View className="w-11 h-11 rounded-xl bg-[#f1c40f]/10 border border-[#f1c40f]/30 items-center justify-center mr-3">
                          <Ionicons name="trophy" size={20} color="#f1c40f" />
                        </View>
                      )}

                      <View className="flex-1 mr-2">
                        <View className="flex-row items-center flex-wrap">
                          <Text className="text-white text-sm font-bold mr-2" numberOfLines={1}>
                            {t.name}
                          </Text>
                          {Boolean(t.group) && (
                            <View className="bg-[#23c55e]/15 border border-[#23c55e]/40 px-2 py-0.5 rounded">
                              <Text className="text-[#23c55e] text-[9px] font-bold">
                                Group {t.group}
                              </Text>
                            </View>
                          )}
                        </View>

                        <Text className="text-[#888888] text-[11px] mt-0.5" numberOfLines={1}>
                          {t.format}
                          {Boolean(t.city || t.venue) ? ` • ${t.city || t.venue}` : ''}
                        </Text>

                        {Boolean(t.startDate) && (
                          <Text className="text-[#666666] text-[10px] mt-0.5">
                            {t.startDate}
                            {Boolean(t.endDate) ? ` – ${t.endDate}` : ''}
                          </Text>
                        )}
                      </View>

                      <View className="items-end">
                        <View className="bg-[#1a1a1a] border border-[#2a2a2a] px-2.5 py-0.5 rounded-full mb-1">
                          <Text className="text-[#23c55e] text-[10px] font-bold">
                            {statusLabel}
                          </Text>
                        </View>
                        <Feather name="chevron-right" size={15} color="#666666" />
                      </View>
                    </View>

                    {Boolean(t.standing) && (
                      <View className="flex-row items-center justify-between mt-3 pt-2.5 border-t border-[#1e1e1e]">
                        <Text className="text-[#cccccc] text-[11px] font-semibold">
                          Pos #{t.standing.position} • {t.standing.played}P / {t.standing.won}W /{' '}
                          {t.standing.lost}L
                        </Text>
                        <Text className="text-[#23c55e] text-[11px] font-bold">
                          {t.standing.points} Pts • NRR {t.standing.nrr}
                        </Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })
            ) : (
              <View className="bg-[#121212] border border-[#222222] rounded-2xl p-6 items-center">
                <Ionicons name="trophy-outline" size={26} color="#888888" />
                <Text className="text-white text-sm font-bold mt-2">
                  No Tournament Participation Yet
                </Text>
                <Text className="text-[#888888] text-xs text-center mt-1">
                  When {team.name} joins or is invited to tournaments, standings and details appear here.
                </Text>
              </View>
            )}
          </View>
        )}
      </ScrollView>

      <TeamQrInviteModal
        visible={showQrInviteModal}
        team={team}
        onClose={() => setShowQrInviteModal(false)}
      />
    </SafeAreaView>
  );
}
