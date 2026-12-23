import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  Image,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  BackHandler,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { useAuthStore } from '../../state/stores/authStore.js';
import { playerService } from '../../services/playerService.js';
import { teamService } from '../../services/teamService.js';
import JoinTeamByCodeModal from '../../shared/components/JoinTeamByCodeModal.js';

export default function MyTeamsScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const authUserId = useAuthStore((state) => state.accountData?.id || null);

  const [currentUserId, setCurrentUserId] = useState(authUserId);
  const [teams, setTeams] = useState([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showJoinCodeModal, setShowJoinCodeModal] = useState(false);

  const handleBackToParent = useCallback(() => {
    if (route.params?.returnDestination === 'Profile') {
      navigation.navigate('MainTabs', { screen: 'Profile' });
    } else if (route.params?.returnDestination === 'Create') {
      navigation.navigate('MainTabs', { screen: 'Create' });
    } else if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('MainTabs', { screen: 'Create' });
    }
  }, [navigation, route.params?.returnDestination]);

  const loadTeams = useCallback(async (isRefresh = false) => {
    if (isRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading(true);
    }
    setErrorMessage('');

    try {
      const user = await playerService.getCurrentUser();
      const resolvedUserId = user?.id || user?.playerId || authUserId || null;
      setCurrentUserId(resolvedUserId);

      const myTeams = await teamService.getMyTeams();
      setTeams(Array.isArray(myTeams) ? myTeams : []);
    } catch (err) {
      console.error('Failed to load My Teams:', err);
      setErrorMessage('Unable to load your teams right now.');
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [authUserId]);

  useFocusEffect(
    useCallback(() => {
      loadTeams(false);

      const onBackPress = () => {
        handleBackToParent();
        return true;
      };
      const sub = BackHandler.addEventListener('hardwareBackPress', onBackPress);
      return () => sub.remove();
    }, [loadTeams, handleBackToParent])
  );

  const { createdTeams, joinedTeams } = useMemo(() => {
    const cleanQuery = searchQuery.trim().toLowerCase();

    const matchesQuery = (team) => {
      if (!cleanQuery) return true;
      const name = String(team?.name || '').toLowerCase();
      const shortName = String(team?.shortName || '').toLowerCase();
      return name.includes(cleanQuery) || shortName.includes(cleanQuery);
    };

    const created = [];
    const joined = [];

    for (const team of teams) {
      if (!team || !matchesQuery(team)) continue;

      const isCreatorOrCaptain =
        Boolean(currentUserId) &&
        (team.ownerId === currentUserId ||
          team.captainId === currentUserId ||
          (team.members || []).some(
            (m) => (m.playerId === currentUserId || m.id === currentUserId) && m.isCaptain
          ));

      if (isCreatorOrCaptain) {
        created.push(team);
      } else {
        joined.push(team);
      }
    }

    return { createdTeams: created, joinedTeams: joined };
  }, [teams, searchQuery, currentUserId]);

  const renderTeamCard = (team, userRoleLabel) => {
    const isCaptain = userRoleLabel === 'Captain';
    const initials = (team.shortName || team.name || 'TM').slice(0, 2).toUpperCase();

    return (
      <TouchableOpacity
        key={team.id}
        activeOpacity={0.75}
        onPress={() =>
          navigation.navigate('TeamDetail', {
            teamId: team.id,
            initialTeam: team,
            returnDestination: 'MyTeams',
            parentReturnDestination: route.params?.returnDestination,
          })
        }
        className="flex-row items-center bg-[#121212] border border-[#222222] rounded-2xl p-4 mb-3"
      >
        {team.logo ? (
          <Image
            source={{ uri: team.logo }}
            className="w-12 h-12 rounded-full bg-[#1a1a1a] mr-3.5"
          />
        ) : (
          <View className="w-12 h-12 rounded-full bg-[#1a1a1a] border border-[#2a2a2a] items-center justify-center mr-3.5">
            <Text className="text-[#23c55e] text-sm font-bold">{initials}</Text>
          </View>
        )}

        <View className="flex-1 mr-3">
          <View className="flex-row items-center mb-1">
            <Text className="text-white text-[15px] font-bold flex-shrink" numberOfLines={1}>
              {team.name}
            </Text>
            {team.shortName ? (
              <View className="bg-[#1a1a1a] border border-[#2a2a2a] px-1.5 py-0.5 rounded ml-2">
                <Text className="text-[#888888] text-[10px] font-bold">
                  {team.shortName}
                </Text>
              </View>
            ) : null}
          </View>

          <View className="flex-row items-center">
            <Feather name="map-pin" size={12} color="#888888" />
            <Text className="text-[#888888] text-xs ml-1.5 flex-shrink" numberOfLines={1}>
              {team.location || 'Location not set'}
            </Text>
          </View>
        </View>

        <View className="flex-row items-center">
          <View
            className={`px-3 py-1.5 rounded-full border ${
              isCaptain
                ? 'bg-[#23c55e]/15 border-[#23c55e]/50'
                : 'bg-[#1a1a1a] border-[#2e2e2e]'
            }`}
          >
            <Text
              className={`text-[11px] font-bold ${
                isCaptain ? 'text-[#23c55e]' : 'text-[#cccccc]'
              }`}
            >
              {userRoleLabel}
            </Text>
          </View>
          <Feather name="chevron-right" size={16} color="#666666" style={{ marginLeft: 8 }} />
        </View>
      </TouchableOpacity>
    );
  };

  const renderSectionEmptyState = (title, subtitle, iconName) => (
    <View className="bg-[#121212] border border-[#222222] rounded-2xl px-5 py-7 items-center mb-5">
      <View className="w-11 h-11 rounded-full bg-[#181818] border border-[#262626] items-center justify-center mb-3">
        <MaterialCommunityIcons name={iconName} size={22} color="#888888" />
      </View>
      <Text className="text-white text-sm font-bold text-center mb-1">{title}</Text>
      <Text className="text-[#888888] text-xs text-center leading-5">{subtitle}</Text>
    </View>
  );

  const hasSearch = searchQuery.trim().length > 0;

  return (
    <SafeAreaView className="flex-1 bg-[#0a0a0a]">
      {/* Header */}
      <View className="flex-row items-center justify-between px-4 py-3 border-b border-[#222222]">
        <View className="flex-row items-center flex-1 mr-2">
          <TouchableOpacity onPress={handleBackToParent} className="p-1 mr-3">
            <Feather name="arrow-left" size={22} color="#ffffff" />
          </TouchableOpacity>
          <View className="flex-1">
            <Text className="text-white text-lg font-bold">My Teams</Text>
            <Text className="text-[#888888] text-[11px]">
              {createdTeams.length} Created • {joinedTeams.length} Joined
            </Text>
          </View>
        </View>

        <View className="flex-row items-center gap-2">
          <TouchableOpacity
            onPress={() => setShowJoinCodeModal(true)}
            className="bg-[#1c2920] border border-[#23c55e] px-3 py-1.5 rounded-xl flex-row items-center"
          >
            <MaterialCommunityIcons name="ticket-account" size={14} color="#23c55e" />
            <Text className="text-[#23c55e] text-xs font-bold ml-1.5">Join Code</Text>
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => loadTeams(true)}
            className="bg-[#161616] border border-[#262626] px-3 py-1.5 rounded-xl flex-row items-center"
          >
            <Feather name="refresh-cw" size={13} color="#23c55e" />
            <Text className="text-[#23c55e] text-xs font-semibold ml-1.5">Refresh</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Search Bar */}
      <View className="px-4 pt-4 pb-2">
        <View className="flex-row items-center bg-[#121212] border border-[#222222] rounded-xl px-3.5 h-11">
          <Feather name="search" size={17} color="#888888" />
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search teams by name..."
            placeholderTextColor="#666666"
            autoCapitalize="none"
            autoCorrect={false}
            className="flex-1 text-white text-sm ml-2.5"
          />
          {hasSearch && (
            <TouchableOpacity onPress={() => setSearchQuery('')}>
              <Feather name="x-circle" size={17} color="#888888" />
            </TouchableOpacity>
          )}
        </View>
      </View>

      <ScrollView
        contentContainerClassName="px-4 pt-3 pb-12 flex-grow"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={() => loadTeams(true)}
            tintColor="#23c55e"
          />
        }
      >
        {isLoading ? (
          <View className="flex-1 justify-center items-center py-20">
            <ActivityIndicator size="large" color="#23c55e" />
            <Text className="text-[#888888] text-xs mt-3">Loading your teams...</Text>
          </View>
        ) : errorMessage ? (
          <View className="flex-1 justify-center items-center py-20 px-6">
            <Feather name="alert-circle" size={32} color="#ef4444" />
            <Text className="text-white text-sm font-semibold mt-3 text-center">
              {errorMessage}
            </Text>
            <TouchableOpacity
              onPress={() => loadTeams(false)}
              className="mt-4 bg-[#161616] border border-[#2a2a2a] px-4 py-2 rounded-xl"
            >
              <Text className="text-[#23c55e] text-xs font-bold">Try Again</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            {/* Section 1: Created Teams */}
            <View className="mb-5">
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-white text-base font-bold">Created Teams</Text>
                <View className="bg-[#161616] border border-[#262626] px-2.5 py-0.5 rounded-full">
                  <Text className="text-[#888888] text-[11px] font-bold">
                    {createdTeams.length}
                  </Text>
                </View>
              </View>

              {createdTeams.length > 0
                ? createdTeams.map((team) => renderTeamCard(team, 'Captain'))
                : renderSectionEmptyState(
                    hasSearch ? 'No matching created teams' : 'No created teams yet',
                    hasSearch
                      ? `No teams you created match "${searchQuery.trim()}".`
                      : 'Create a team from the Create tab to captain your own squad.',
                    'shield-plus-outline'
                  )}
            </View>

            {/* Section 2: Joined Teams */}
            <View className="mb-4">
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-white text-base font-bold">Joined Teams</Text>
                <View className="bg-[#161616] border border-[#262626] px-2.5 py-0.5 rounded-full">
                  <Text className="text-[#888888] text-[11px] font-bold">
                    {joinedTeams.length}
                  </Text>
                </View>
              </View>

              {joinedTeams.length > 0
                ? joinedTeams.map((team) => renderTeamCard(team, 'Player'))
                : renderSectionEmptyState(
                    hasSearch ? 'No matching joined teams' : 'No joined teams yet',
                    hasSearch
                      ? `No teams you joined match "${searchQuery.trim()}".`
                      : 'Accept a team invitation in Notifications or tap Join Code above to join a squad.',
                    'account-group-outline'
                  )}
            </View>
          </>
        )}
      </ScrollView>

      <JoinTeamByCodeModal
        visible={showJoinCodeModal}
        onClose={() => setShowJoinCodeModal(false)}
        onJoined={() => loadTeams(true)}
      />
    </SafeAreaView>
  );
}
