import 'dart:async';
import 'dart:js_interop';

import 'package:flutter/material.dart';
import 'package:web/web.dart' as web;

import 'generation_video.dart' show GenerationPoster;

@JS('fateH5.metaBrowser')
external JSString? get _metaBrowser;
@JS('fateH5.metaPlatform')
external JSString? get _metaPlatform;

bool get _instagramAndroid =>
    _metaBrowser?.toDart == 'instagram' && _metaPlatform?.toDart == 'android';

bool get _iosBrowser {
  final navigator = web.window.navigator;
  final agent = navigator.userAgent;
  return RegExp(r'iPhone|iPad|iPod').hasMatch(agent) ||
      (agent.contains('Macintosh') && navigator.maxTouchPoints > 1);
}

/// Own the web video element so JY's CSS mask applies to its video surface.
class GenerationVideo extends StatefulWidget {
  const GenerationVideo({
    required this.active,
    required this.reduced,
    super.key,
  });
  final bool active, reduced;
  @override
  State<GenerationVideo> createState() => _GenerationVideoState();
}

class _GenerationVideoState extends State<GenerationVideo>
    with WidgetsBindingObserver {
  web.HTMLVideoElement? _video;
  web.HTMLImageElement? _lightweightImage;
  final _events = <StreamSubscription<web.Event>>[];
  Timer? _watchdog, _playRetry, _imageRetry;
  bool _failed = false, _playPending = false, _imageFailed = false;
  int _playAttempts = 0, _imageAttempts = 0;
  double _lastTime = 0;
  DateTime _advanced = DateTime.now();
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  void _created(Object element) {
    final video = element as web.HTMLVideoElement;
    _video = video;
    video
      ..src = Uri.base
          .resolve(
            _iosBrowser
                ? 'media/report-loading-inline.mp4'
                : 'media/report-loading-web.mp4',
          )
          .toString()
      ..poster = Uri.base
          .resolve('assets/assets/images/report-loading-poster.webp')
          .toString()
      ..muted = true
      ..playsInline = true
      ..autoplay = widget.active
      ..loop = true
      ..preload = 'auto';
    video.setAttribute('aria-hidden', 'true');
    video.setAttribute('webkit-playsinline', 'true');
    video.setAttribute('x5-playsinline', 'true');
    _styleSurface(video);
    video.style
      ..opacity = '0'
      ..visibility = 'hidden';
    _events.add(video.onPlaying.listen((_) => _playAttempts = 0));
    _events.add(
      video.onEnded.listen((_) {
        if (widget.active) unawaited(_play());
      }),
    );
    _events.add(video.onError.listen((_) => _playbackFailed()));
    _events.add(
      web.document.onVisibilityChange.listen((_) {
        if (web.document.visibilityState == 'hidden') {
          video.pause();
        } else if (widget.active) {
          _advanced = DateTime.now();
          unawaited(_play());
        }
      }),
    );
    if (widget.active) _start();
  }

  void _createdImage(Object element) {
    final image = element as web.HTMLImageElement;
    final source = Uri.base.resolve(
      'assets/assets/images/report-loading-animated.webp',
    );
    _styleSurface(image);
    image
      ..src = source.toString()
      ..alt = '';
    image.style
      ..backgroundImage =
          'url("${Uri.base.resolve('assets/assets/images/report-loading-poster.webp')}")'
      ..backgroundSize = 'contain'
      ..backgroundRepeat = 'no-repeat'
      ..backgroundPosition = 'center';
    image.setAttribute('aria-hidden', 'true');
    _events.add(
      image.onError.listen((_) {
        if (!mounted || !widget.active) return;
        if (++_imageAttempts > 3) {
          setState(() => _imageFailed = true);
          return;
        }
        _imageRetry?.cancel();
        _imageRetry = Timer(Duration(milliseconds: 500 * _imageAttempts), () {
          if (mounted && widget.active) {
            image.src = source
                .replace(queryParameters: {'retry': '$_imageAttempts'})
                .toString();
          }
        });
      }),
    );
  }

  void _createdLightweightImage(Object element) {
    final image = element as web.HTMLImageElement;
    _lightweightImage = image;
    image
      ..src = Uri.base
          .resolve('assets/assets/images/report-loading-poster.webp')
          .toString()
      ..alt = '';
    image.setAttribute('aria-hidden', 'true');
    image.className = 'fate-generation-lite';
    image.style
      ..width = '100%'
      ..height = '100%'
      ..objectFit = 'contain'
      ..pointerEvents = 'none'
      ..visibility = widget.active ? 'visible' : 'hidden';
  }

  void _styleSurface(web.HTMLElement element) {
    final style = element.style;
    style
      ..width = '100%'
      ..height = '100%'
      ..objectFit = 'contain'
      ..pointerEvents = 'none'
      ..transform = 'scale(1.06)'
      ..background = 'transparent'
      ..transition = 'opacity .7s ease-out';
    const mask =
        'radial-gradient(ellipse closest-side, #000 64%, #000e 77%, #0008 89%, transparent 100%),'
        'linear-gradient(to right, transparent, #000 18% 82%, transparent),'
        'linear-gradient(to bottom, #000 76%, #000b 90%, transparent)';
    style.setProperty('mask-image', mask);
    style.setProperty('mask-composite', 'intersect');
    style.setProperty('-webkit-mask-image', mask);
    style.setProperty('-webkit-mask-composite', 'source-in');
  }

  @override
  void didUpdateWidget(covariant GenerationVideo oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.active != widget.active) {
      if (widget.active) {
        _start();
        _lightweightImage?.style.visibility = 'visible';
      } else {
        _video?.pause();
        _video?.style.visibility = 'hidden';
        _lightweightImage?.style.visibility = 'hidden';
        _watchdog?.cancel();
      }
    }
  }

  void _start() {
    final video = _video;
    if (video == null || !mounted || _failed) return;
    video.style.visibility = 'visible';
    video.style.opacity = '1';
    _advanced = DateTime.now();
    unawaited(_play());
    _watchdog?.cancel();
    _watchdog = Timer.periodic(const Duration(seconds: 1), (_) {
      if (!mounted || !widget.active) return;
      if (web.document.visibilityState == 'hidden') {
        _advanced = DateTime.now();
        return;
      }
      final position = video.currentTime.toDouble();
      if ((position - _lastTime).abs() > .01) {
        _lastTime = position;
        _advanced = DateTime.now();
      } else if (DateTime.now().difference(_advanced) >=
          const Duration(seconds: 8)) {
        _playbackFailed();
      }
    });
  }

  Future<void> _play() async {
    if (!mounted || _failed || _playPending || !widget.active) {
      return;
    }
    _playPending = true;
    try {
      await _video?.play().toDart;
    } catch (_) {
      if (mounted && widget.active && !_failed) {
        if (++_playAttempts < 3) {
          _playRetry?.cancel();
          _playRetry = Timer(const Duration(milliseconds: 300), () {
            if (web.document.visibilityState != 'hidden') unawaited(_play());
          });
        } else {
          _playbackFailed();
        }
      }
    } finally {
      _playPending = false;
    }
  }

  void _playbackFailed() {
    if (!mounted) return;
    _watchdog?.cancel();
    _playRetry?.cancel();
    _video?.pause();
    _video?.style.visibility = 'hidden';
    if (!_failed) setState(() => _failed = true);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && widget.active) {
      _advanced = DateTime.now();
      unawaited(_play());
    } else {
      _video?.pause();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _watchdog?.cancel();
    _playRetry?.cancel();
    _imageRetry?.cancel();
    for (final event in _events) {
      unawaited(event.cancel());
    }
    _video?.pause();
    _video?.removeAttribute('src');
    _video?.load();
    _lightweightImage?.removeAttribute('src');
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => _instagramAndroid
      ? widget.reduced
            ? Opacity(
                opacity: widget.active ? 1 : 0,
                child: const GenerationPoster(
                  lightweight: true,
                  animate: false,
                ),
              )
            : HtmlElementView.fromTagName(
                key: const ValueKey('generation-lite-image'),
                tagName: 'img',
                onElementCreated: _createdLightweightImage,
              )
      : widget.reduced || _imageFailed
      ? Opacity(opacity: widget.active ? 1 : 0, child: const GenerationPoster())
      : _failed
      ? Opacity(
          opacity: widget.active ? 1 : 0,
          // Native image animation does not depend on media autoplay or Flutter codecs.
          child: HtmlElementView.fromTagName(
            key: const ValueKey('generation-moving-image'),
            tagName: 'img',
            onElementCreated: _createdImage,
          ),
        )
      : Stack(
          fit: StackFit.expand,
          children: [
            Opacity(
              opacity: widget.active ? 1 : 0,
              child: const GenerationPoster(
                key: ValueKey('generation-first-frame'),
              ),
            ),
            HtmlElementView.fromTagName(
              key: const ValueKey('generation-video'),
              tagName: 'video',
              onElementCreated: _created,
            ),
          ],
        );
}
