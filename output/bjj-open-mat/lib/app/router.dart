import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../core/auth/auth_service.dart';

final routerProvider = Provider<GoRouter>((ref) {
  final authState = ref.watch(authStateProvider);

  return GoRouter(
    initialLocation: '/splash',
    redirect: (context, state) {
      final isAuth = authState.status == AuthStatus.authenticated;
      final isLoggingIn = state.matchedLocation == '/login';
      final isSplash = state.matchedLocation == '/splash';
      final isRoleSelect = state.matchedLocation == '/role-select';
      final isProfileSetup = state.matchedLocation == '/profile-setup';

      if (isSplash) return null; // always allow splash
      if (!isAuth && !isLoggingIn) return '/login';
      if (isAuth && isLoggingIn) return '/';
      return null;
    },
    routes: [
      GoRoute(
        path: '/splash',
        builder: (context, state) => const _PlaceholderScreen(name: 'Splash'),
      ),
      GoRoute(
        path: '/login',
        builder: (context, state) => const _PlaceholderScreen(name: 'Login'),
      ),
      GoRoute(
        path: '/role-select',
        builder: (context, state) => const _PlaceholderScreen(name: 'Role Select'),
      ),
      GoRoute(
        path: '/profile-setup',
        builder: (context, state) => const _PlaceholderScreen(name: 'Profile Setup'),
      ),

      // Practitioner shell
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) => _ScaffoldWithNavBar(shell: shell, isOwner: false),
        branches: [
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/',
              builder: (context, state) => const _PlaceholderScreen(name: 'Discover'),
              routes: [
                GoRoute(
                  path: 'gym/:id',
                  builder: (context, state) => _PlaceholderScreen(name: 'Gym ${state.pathParameters["id"]}'),
                  routes: [
                    GoRoute(
                      path: 'directions',
                      builder: (context, state) => const _PlaceholderScreen(name: 'Directions'),
                    ),
                  ],
                ),
                GoRoute(
                  path: 'open-mat/:id',
                  builder: (context, state) => _PlaceholderScreen(name: 'Open Mat ${state.pathParameters["id"]}'),
                  routes: [
                    GoRoute(
                      path: 'checkin-success',
                      builder: (context, state) => const _PlaceholderScreen(name: 'Check-in Success'),
                    ),
                    GoRoute(
                      path: 'review',
                      builder: (context, state) => const _PlaceholderScreen(name: 'Review'),
                    ),
                  ],
                ),
              ],
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/search',
              builder: (context, state) => const _PlaceholderScreen(name: 'Search'),
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/training',
              builder: (context, state) => const _PlaceholderScreen(name: 'My Training'),
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/profile',
              builder: (context, state) => const _PlaceholderScreen(name: 'Profile'),
              routes: [
                GoRoute(
                  path: 'edit',
                  builder: (context, state) => const _PlaceholderScreen(name: 'Edit Profile'),
                ),
                GoRoute(
                  path: 'favorites',
                  builder: (context, state) => const _PlaceholderScreen(name: 'Favorites'),
                ),
              ],
            ),
            GoRoute(
              path: '/user/:id',
              builder: (context, state) => _PlaceholderScreen(name: 'User ${state.pathParameters["id"]}'),
            ),
          ]),
        ],
      ),

      // Gym owner shell
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) => _ScaffoldWithNavBar(shell: shell, isOwner: true),
        branches: [
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/owner/dashboard',
              builder: (context, state) => const _PlaceholderScreen(name: 'Owner Dashboard'),
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/owner/gyms',
              builder: (context, state) => const _PlaceholderScreen(name: 'My Gyms'),
              routes: [
                GoRoute(
                  path: 'add',
                  builder: (context, state) => const _PlaceholderScreen(name: 'Add Gym'),
                ),
                GoRoute(
                  path: ':id',
                  builder: (context, state) => _PlaceholderScreen(name: 'Gym Admin ${state.pathParameters["id"]}'),
                ),
              ],
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/owner/sessions',
              builder: (context, state) => const _PlaceholderScreen(name: 'Sessions'),
              routes: [
                GoRoute(
                  path: 'create',
                  builder: (context, state) => const _PlaceholderScreen(name: 'Create Session'),
                ),
                GoRoute(
                  path: ':id',
                  builder: (context, state) => _PlaceholderScreen(name: 'Session ${state.pathParameters["id"]}'),
                  routes: [
                    GoRoute(
                      path: 'attendance',
                      builder: (context, state) => const _PlaceholderScreen(name: 'Attendance'),
                    ),
                  ],
                ),
              ],
            ),
          ]),
          StatefulShellBranch(routes: [
            GoRoute(
              path: '/owner/profile',
              builder: (context, state) => const _PlaceholderScreen(name: 'Owner Profile'),
            ),
          ]),
        ],
      ),

      // Settings (shared)
      GoRoute(
        path: '/settings',
        builder: (context, state) => const _PlaceholderScreen(name: 'Settings'),
      ),
      GoRoute(
        path: '/notifications',
        builder: (context, state) => const _PlaceholderScreen(name: 'Notifications'),
      ),
    ],
  );
});

class _ScaffoldWithNavBar extends StatelessWidget {
  final StatefulNavigationShell shell;
  final bool isOwner;

  const _ScaffoldWithNavBar({required this.shell, required this.isOwner});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: shell,
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: (index) => shell.goBranch(index),
        destinations: isOwner
            ? const [
                NavigationDestination(icon: Icon(Icons.dashboard), label: 'Dashboard'),
                NavigationDestination(icon: Icon(Icons.store), label: 'Gyms'),
                NavigationDestination(icon: Icon(Icons.event), label: 'Sessions'),
                NavigationDestination(icon: Icon(Icons.person), label: 'Profile'),
              ]
            : const [
                NavigationDestination(icon: Icon(Icons.explore), label: 'Discover'),
                NavigationDestination(icon: Icon(Icons.search), label: 'Search'),
                NavigationDestination(icon: Icon(Icons.fitness_center), label: 'Training'),
                NavigationDestination(icon: Icon(Icons.person), label: 'Profile'),
              ],
      ),
    );
  }
}

class _PlaceholderScreen extends StatelessWidget {
  final String name;
  const _PlaceholderScreen({required this.name});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(name)),
      body: Center(child: Text('$name — placeholder')),
    );
  }
}
