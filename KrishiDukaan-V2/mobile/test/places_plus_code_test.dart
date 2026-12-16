import 'package:flutter_test/flutter_test.dart';
import 'package:krishidukaan_app/core/services/places_service.dart';

void main() {
  test('Plus Codes are dropped from geocoded addresses', () {
    expect(PlacesService.withoutPlusCode('QR75+PM6, Kajla, Maharashtra 431213'),
        'Kajla, Maharashtra 431213');
    expect(PlacesService.withoutPlusCode('7JCMQR75+PM6 Main Road, Kajla'), 'Main Road, Kajla');
    expect(PlacesService.withoutPlusCode('Gat No. 12+3, Near Bus Stand'), 'Gat No. 12+3, Near Bus Stand');
  });
}
