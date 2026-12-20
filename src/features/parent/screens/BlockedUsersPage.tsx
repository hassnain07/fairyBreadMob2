import React, { useState } from 'react';
import {
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { UserX } from 'lucide-react-native';
import { colors, space, radius, shadow } from '@/theme';
import { Skeleton } from '@/components/ui/Skeleton';
import { dataClient } from '@/lib/data/client';

type BlockedUser = { blocked_id: string; display_name: string; created_at: string };

function BlockedRow({ item, onUnblock }: { item: BlockedUser; onUnblock: () => void }) {
  return (
    <View style={[styles.row, shadow.card]}>
      <View style={styles.rowAvatar}>
        <UserX size={18} color={colors.muted} />
      </View>
      <View style={styles.rowBody}>
        <Text style={styles.rowName}>{item.display_name}</Text>
        <Text style={styles.rowDate}>
          Blocked {new Date(item.created_at).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}
        </Text>
      </View>
      <TouchableOpacity style={styles.unblockBtn} onPress={onUnblock} activeOpacity={0.7}>
        <Text style={styles.unblockBtnText}>Unblock</Text>
      </TouchableOpacity>
    </View>
  );
}

export function BlockedUsersPage() {
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);

  const { data: blocked = [], isLoading } = useQuery({
    queryKey: ['blocked_users'],
    queryFn:  () => dataClient.getBlockedUsers(),
    staleTime: 30_000,
  });

  const { mutate: unblock } = useMutation({
    mutationFn: (id: string) => dataClient.unblockUser(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['blocked_users'] }),
    onError: (e: any) => Alert.alert('Error', e?.message ?? 'Could not unblock user.'),
  });

  const handleUnblock = (item: BlockedUser) => {
    Alert.alert(
      `Unblock ${item.display_name}?`,
      'They will be able to message you again.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unblock', onPress: () => unblock(item.blocked_id) },
      ]
    );
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    await qc.invalidateQueries({ queryKey: ['blocked_users'] });
    setRefreshing(false);
  };

  return (
    <View style={styles.root}>
      {isLoading ? (
        <View style={styles.content}>
          {[1, 2].map(i => <Skeleton key={i} height={64} borderRadius={radius.card} />)}
        </View>
      ) : (
        <FlatList
          data={blocked as BlockedUser[]}
          keyExtractor={b => b.blocked_id}
          renderItem={({ item }) => (
            <BlockedRow item={item} onUnblock={() => handleUnblock(item)} />
          )}
          contentContainerStyle={styles.content}
          ItemSeparatorComponent={() => <View style={{ height: space.md }} />}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor={colors.pink} />}
          ListEmptyComponent={
            <View style={styles.emptyWrap}>
              <Text style={styles.emptyText}>You haven't blocked anyone.</Text>
            </View>
          }
          showsVerticalScrollIndicator={false}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.paper },
  content: { padding: space.lg, gap: space.md, flexGrow: 1 },

  row: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    backgroundColor: colors.card, borderRadius: radius.card,
    padding: space.md, borderWidth: 1, borderColor: colors.line,
  },
  rowAvatar: {
    width: 40, height: 40, borderRadius: 20,
    backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center',
  },
  rowBody: { flex: 1 },
  rowName: { fontFamily: 'DMSans-SemiBold', fontSize: 14, color: colors.ink },
  rowDate: { fontFamily: 'DMSans-Regular', fontSize: 11, color: colors.muted, marginTop: 2 },

  unblockBtn: {
    backgroundColor: colors.pinkSoft, borderRadius: radius.md,
    paddingHorizontal: space.md, paddingVertical: space.xs,
    borderWidth: 1, borderColor: colors.avatar.pink.bg,
  },
  unblockBtnText: { fontFamily: 'DMSans-SemiBold', fontSize: 12, color: colors.pink },

  emptyWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingVertical: space.huge },
  emptyText: { fontFamily: 'DMSans-Regular', fontSize: 13, color: colors.muted },
});
