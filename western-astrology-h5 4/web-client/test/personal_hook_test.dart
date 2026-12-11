import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:fate_h5/app/controller.dart';
import 'package:fate_h5/app/h5_app.dart';
import 'package:fate_h5/core/models.dart';
import 'package:fate_h5/core/repository.dart';
import 'support.dart';

void main() {
  testWidgets(
    'closing failed timing checkout refreshes availability and removes payment entry',
    (tester) async {
      final data = personalFixture();
      data['price'] = {...object(data['price']), 'mode': 'direct'};
      data['payment_simulation'] = true;
      var failed = false;
      final browser = TestBrowser();
      final controller = H5Controller(
        translations(),
        ReportRepository(
          browser,
          client: MockClient((request) async {
            if (request.url.path.endsWith('/payment')) {
              failed = true;
              return http.Response(
                '{"code":"life_personal_periods_unavailable"}',
                409,
                headers: {'content-type': 'application/json'},
              );
            }
            if (request.url.path.endsWith('/payment/check')) {
              return http.Response(
                '{"paid":false}',
                200,
                headers: {'content-type': 'application/json'},
              );
            }
            if (failed) {
              data['personal'] = {
                ...object(data['personal']),
                'availability': {'full_report': false, 'reason': 'unavailable'},
              };
            }
            return http.Response(
              jsonEncode(data),
              200,
              headers: {'content-type': 'application/json; charset=utf-8'},
            );
          }),
        ),
        browser,
        language: 'zh',
      );
      await tester.pumpWidget(
        H5App(
          controller: controller,
          initialLocation: '/report.html?id=${data['id']}&lang=zh&checkout=1',
        ),
      );
      await tester.pumpAndSettle();
      final pay = find.byKey(const ValueKey('jy-payment-preview'));
      await tester.ensureVisible(pay);
      await tester.tap(pay);
      await tester.pumpAndSettle();
      expect(failed, isTrue);
      await tester.tap(find.text(controller.copy.t('checkout', 'close')));
      await tester.pumpAndSettle();
      expect(find.byKey(const ValueKey('jy-payment-preview')), findsNothing);
      expect(
        find.text(controller.copy.t('jy', 'personal.unavailable')),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox.shrink());
      controller.dispose();
    },
  );
  test('a ready paid hook report requires its answer', () {
    final data = personalFixture(full: true);
    final personal = object(data['personal']);
    personal['hook'] = {
      'trait_index': 1,
      'question': 'How can I state my needs clearly?',
    };
    data['personal'] = personal;
    expect(() => LifeReport.parse(data), throwsFormatException);
    personal['hook_answer'] = '   ';
    expect(() => LifeReport.parse(data), throwsFormatException);
    data['access'] = 'preview';
    expect(LifeReport.parse(data).hasPreview, isTrue);
  });
  test(
    'personal hook rejects an invalid trait reference but accepts legacy reports',
    () {
      final data = personalFixture();
      expect(LifeReport.parse(data).hasPreview, isTrue);
      final personal = object(data['personal']);
      personal['hook'] = {
        'trait_index': 3,
        'question': 'Which pattern should I reconsider?',
      };
      data['personal'] = personal;
      expect(() => LifeReport.parse(data), throwsFormatException);
    },
  );

  for (final language in ['zh', 'th']) {
    for (final full in [false, true]) {
      testWidgets(
        'hook and authorized answer render on a narrow $language ${full ? 'paid' : 'free'} report',
        (tester) async {
          tester.view.physicalSize = const Size(360, 740);
          tester.view.devicePixelRatio = 1;
          addTearDown(tester.view.resetPhysicalSize);
          addTearDown(tester.view.resetDevicePixelRatio);
          final data = personalFixture(language: language, full: true);
          if (!full) data['access'] = 'preview';
          final personal = object(data['personal']);
          final question = language == 'zh'
              ? '怎样避免在需要表达立场时再次退让，并让自己的需求被认真听见？'
              : 'จะสื่อสารความต้องการของตัวเองให้ชัดเจนได้อย่างไรโดยไม่ยอมถอยทุกครั้งที่ต้องแสดงจุดยืน?';
          personal['hook'] = {'trait_index': 2, 'question': question};
          personal['hook_answer'] =
              'PAID ANSWER: name your boundary before making a compromise.';
          data['personal'] = personal;
          final browser = TestBrowser();
          final controller = H5Controller(
            translations(),
            ReportRepository(
              browser,
              client: MockClient(
                (request) async => http.Response(
                  jsonEncode(data),
                  200,
                  headers: {'content-type': 'application/json; charset=utf-8'},
                ),
              ),
            ),
            browser,
            language: language,
          );
          await tester.pumpWidget(
            H5App(
              controller: controller,
              initialLocation:
                  '/report.html?id=${data['id']}&lang=$language&checkout=1',
            ),
          );
          await tester.pumpAndSettle();
          expect(find.text(question), findsOneWidget);
          expect(
            find.text(personal['hook_answer'] as String),
            full ? findsOneWidget : findsNothing,
          );
          if (!full) {
            expect(find.text('฿30'), findsOneWidget);
            expect(
              find.byKey(const ValueKey('checkout-theme-badges')),
              findsNothing,
            );
            expect(
              find.byKey(const ValueKey('personal-checkout-contents')),
              findsOneWidget,
            );
            if (language == 'zh') {
              expect(find.text('继续推演 · 查看关键月份'), findsOneWidget);
            }
          }
          expect(tester.takeException(), isNull);
          await tester.pumpWidget(const SizedBox.shrink());
          controller.dispose();
        },
      );
    }
  }
}
