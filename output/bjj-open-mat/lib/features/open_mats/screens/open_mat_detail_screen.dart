import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../../app/theme.dart';
import '../../../core/api/api_client.dart';
import '../../../core/api/endpoints.dart';
import '../../../shared/widgets/error_state.dart';
import '../models/open_mat.dart';

final openMatDetailProvider = FutureProvider.family<OpenMat, String>((ref, id) async {
  final api = ref.read(apiClientProvider);
  final response = await api.get(Endpoints.openMatById(id));
  return OpenMat.fromJson(response.data['data'] as Map<String, dynamic>);
});

class OpenMatDetailScreen extends ConsumerWidget {
  final String openMatId;
  const OpenMatDetailScreen({super.key, required this.openMatId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final matAsync = ref.watch(openMatDetailProvider(openMatId));

    return Scaffold(
      body: matAsync.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (e, _) => ErrorState(message: e.toString(), onRetry: () => ref.invalidate(openMatDetailProvider(openMatId))),
        data: (mat) => CustomScrollView(
          slivers: [
            SliverAppBar(
              expandedHeight: 180,
              pinned: true,
              flexibleSpace: FlexibleSpaceBar(
                title: Text(mat.title),
                background: Container(
                  decoration: const BoxDecoration(
                    gradient: LinearGradient(colors: [StitchTokens.primary, StitchTokens.secondary], begin: Alignment.topLeft, end: Alignment.bottomRight),
                  ),
                ),
              ),
            ),
            SliverPadding(
              padding: const EdgeInsets.all(StitchTokens.md),
              sliver: SliverList(delegate: SliverChildListDelegate([
                // Badges
                Row(children: [
                  _Badge(mat.skillBadge, StitchTokens.accent),
                  const SizedBox(width: 8),
                  _Badge(mat.giBadge, StitchTokens.secondary),
                  if (mat.isRecurring) ...[const SizedBox(width: 8), _Badge('Recurring', StitchTokens.warning)],
                ]),
                const SizedBox(height: StitchTokens.lg),

                // Time
                ListTile(
                  leading: const Icon(Icons.schedule, color: StitchTokens.accent),
                  title: Text('${mat.dayName} ${mat.startTime} – ${mat.endTime}'),
                  subtitle: mat.specificDate != null ? Text(mat.specificDate!) : null,
                ),

                // Gym
                if (mat.gymName != null) ListTile(
                  leading: const Icon(Icons.store, color: StitchTokens.secondary),
                  title: Text(mat.gymName!),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => context.go('/gym/${mat.gymId}'),
                ),

                // Participants
                if (mat.maxParticipants != null && mat.maxParticipants! > 0)
                  ListTile(
                    leading: const Icon(Icons.people),
                    title: Text('${mat.checkinCount ?? 0} / ${mat.maxParticipants} participants'),
                    subtitle: LinearProgressIndicator(
                      value: (mat.checkinCount ?? 0) / mat.maxParticipants!,
                      color: StitchTokens.accent,
                      backgroundColor: StitchTokens.accent.withValues(alpha: 0.15),
                    ),
                  ),

                // Description
                if (mat.description != null) ...[
                  const SizedBox(height: StitchTokens.md),
                  Text('About', style: Theme.of(context).textTheme.headlineMedium),
                  const SizedBox(height: StitchTokens.sm),
                  Text(mat.description!, style: Theme.of(context).textTheme.bodyLarge),
                ],
              ])),
            ),
          ],
        ),
      ),
      bottomNavigationBar: matAsync.whenOrNull(
        data: (mat) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(StitchTokens.md),
            child: SizedBox(
              height: 52,
              child: ElevatedButton.icon(
                icon: const Icon(Icons.check_circle),
                label: const Text('Check In'),
                style: ElevatedButton.styleFrom(backgroundColor: StitchTokens.accent),
                onPressed: mat.isCancelled ? null : () async {
                  HapticFeedback.heavyImpact();
                  final api = ref.read(apiClientProvider);
                  try {
                    await api.post(Endpoints.openMatCheckin(openMatId));
                    if (context.mounted) context.go('/open-mat/$openMatId/checkin-success');
                  } catch (e) {
                    if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Check-in failed: $e')));
                  }
                },
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  final String label;
  final Color color;
  const _Badge(this.label, this.color);

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.15), borderRadius: BorderRadius.circular(StitchTokens.radiusPill)),
      child: Text(label, style: TextStyle(color: color, fontSize: 13, fontWeight: FontWeight.w600)),
    );
  }
}
