# Xếp rập cắt vải (IT Hackathon 2026, vòng loại)

Bộ giải bài toán lập sơ đồ cắt vải: cho một tấm vải hình chữ nhật (mặc định 6000 × 1500 mm) và một bộ rập gồm nhiều mảnh đa giác hoặc hình tròn, hãy xếp được **nhiều bộ hoàn chỉnh nhất** sao cho hai mảnh bất kỳ cách nhau ít nhất 1 mm, mảnh nằm trọn trong vải, chỉ xoay không lật.

Gồm hai sản phẩm dùng chung một thuật toán:

| File | Mô tả |
|---|---|
| `index.html` | Ứng dụng web chạy offline (một file): nạp đề bài, tự tối ưu, vẽ bố cục, tự kiểm tra khe cắt và báo số vi phạm |
| `solver.js` | Chương trình dòng lệnh (Node.js): đọc file JSON đề bài, ghi file JSON output theo đúng định dạng của đề |
| `sample_outputs.zip` | Output mẫu cho 5 file đầu của bộ dữ liệu huấn luyện |

## Cách dùng

### Ứng dụng web

1. Mở `index.html` bằng trình duyệt (không cần cài đặt, không cần mạng).
2. Bước 1: chọn hoặc kéo thả file đề bài `.json`. Trang tự chạy tối ưu.
3. Bước 2 (tuỳ chọn): chỉnh khe, lề, thời gian tối ưu rồi bấm **Tối ưu hoá** để chạy lại. Nút **Xếp nhanh** là cách xếp theo kệ, chạy tức thì.
4. Xem bố cục (kéo để di chuyển, Ctrl + cuộn chuột để phóng to, lọc theo bộ), đọc số bộ hợp lệ, vải thừa, tỉ lệ dùng vải và khe nhỏ nhất đo được.
5. Bấm **Tải output.json** để lấy kết quả. Nếu có vi phạm, danh sách lỗi cho phép bấm vào để phóng to đúng chỗ.
6. Đã có `output.json` từ nơi khác? Nạp ở mục "Đã có output.json từ Colab?" để xem và kiểm tra.

### Dòng lệnh

Cần Node.js 16 trở lên, không cần cài thêm gói nào.

```bash
node solver.js input.json output.json [so_giay_toi_da]
```

- Mặc định tối đa 90 giây, giới hạn trên 105 giây (đề cho 2 phút mỗi bộ test).
- Chương trình dừng sớm nếu chạm cận trên diện tích hoặc nếu một phần ba thời gian trôi qua mà không tìm thêm được bộ nào.
- Sau khi xếp, chương trình tự kiểm tra lại bằng hình học vector. Nếu bố cục còn vi phạm, chương trình ghi danh sách rỗng và thoát với mã 2.
- Kết quả in ra dạng: `n=31 bộ, WA=... mm2, dùng vải 86.43%, khe nhỏ nhất 1.0010 mm, 81.3 s`.

Chạy hàng loạt:

```bash
mkdir -p out
for f in train/set_0000*.json; do
  node solver.js "$f" "out/$(basename "$f" .json).out.json" 100
done
```

### Định dạng

Đầu vào theo đề: `L`, `W` và danh sách `pieces`, mỗi mảnh có `id`, `quantity` và `vertices` (đa giác, ngược chiều kim đồng hồ) hoặc `radius` (hình tròn).

Đầu ra:

```json
{"placements": [
  {"set_id": 1, "piece_id": "R1", "vertices": [[0,0],[60,0],[60,80],[0,80]]},
  {"set_id": 1, "piece_id": "C1", "center": [260, 50]}
]}
```

Toạ độ được in với 9 chữ số thập phân, đủ để mỗi mảnh nộp vẫn là bản xoay và dời của đa giác gốc trong dung sai 0,000001 mm.

## Thuật toán

1. **Xoay theo hình chữ nhật bao nhỏ nhất** của bao lồi (rotating calipers) cho mỗi mảnh, thay vì chỉ 0° hoặc 90°.
2. **Ghép và xếp chồng mảnh bù nhau.** Trượt mảnh này vào sát mảnh kia đến đúng khe cắt, khoảng cách dò bằng hình học vector (theo bước an toàn, giống sphere tracing). Thử cả căn theo cạnh dài lẫn nhiều hướng tiến vào, xoay 0°/180°/±90°; chọn vị trí tốt nhất rồi tinh chỉnh. Các cặp tốt nhất lại được ghép thành cụm lớn hơn, và các bản cùng chiều được xếp chồng thành dải.
3. **Xếp các khối bằng MaxRects** (ba cách chấm điểm vị trí, ba thứ tự sắp xếp), khe cắt được cộng vào kích thước khối.
4. **Tìm nhị phân số bộ n** lớn nhất, rồi thử n+1 bằng xáo trộn ngẫu nhiên đến hết thời gian.
5. **Lấp chỗ trống bằng hình học thật.** Các mảnh nhỏ (khoảng 2–3% diện tích mỗi bộ) được để ra ngoài khâu xếp chữ nhật, rồi nhét vào khe trống giữa các mảnh. Ảnh raster chỉ gợi ý vị trí xuất phát; mỗi vị trí đều được kiểm lại bằng khoảng cách vector.
6. **Gán `set_id` sau cùng.** Vì các mảnh cùng loại hoán đổi được giữa các bộ, thuật toán xếp theo kho mảnh chung rồi mới chia thành các bộ đủ số lượng.
7. **Kiểm tra cuối** bằng hình học vector: khe ≥ 1 mm giữa mọi cặp mảnh (kể cả mảnh nằm trong hõm mảnh khác), mảnh nằm trong vải, đúng là bản xoay và dời của mảnh gốc (độ lệch ≤ 0,000001 mm), mỗi bộ đủ mảnh. Nếu có vi phạm, quay về bản xếp theo kệ.

Tham số mặc định: khe 1,001 mm (đề yêu cầu ≥ 1 mm, để dư 0,001 mm cho an toàn trước sai số), lề mép vải 0,001 mm.

## Kết quả thử nghiệm

Chạy `solver.js` trên 5 file đầu của bộ dữ liệu huấn luyện, mỗi file tối đa 100 giây:

| File | Số loại mảnh | Xếp theo kệ | Tối ưu | Cận trên | Vải được dùng |
|---|---|---|---|---|---|
| set_000000 | 6 | 24 | 31 | 35 | 86,4% |
| set_000001 | 10 | 19 | 23 | 28 | 81,7% |
| set_000002 | 14 | 22 | 28 | 32 | 87,2% |
| set_000003 | 13 | 12 | 16 | 20 | 77,9% |
| set_000004 | 16 | 11 | 14 | 17 | 80,8% |
| **Tổng** | | 88 | 112 | 132 | |

Cận trên tính theo diện tích: n không vượt quá ⌊L × W ÷ diện tích một bộ⌋.

Output của 5 file đã được kiểm tra độc lập bằng thư viện Shapely: khe nhỏ nhất 1,001 mm, không có mảnh nào ra ngoài vải, độ lệch so với bản xoay và dời của mảnh gốc dưới 1e-9 mm, mỗi bộ đủ số lượng mảnh.

## Giới hạn

- Kết quả có thể dao động nhẹ (khoảng 1 bộ) giữa các lần chạy vì thuật toán bị giới hạn theo thời gian.
- Mới thử trên 5 trong 1000 file huấn luyện. Chưa thử với bộ test của ban tổ chức.
- Kết quả chính thức do checker của ban tổ chức xác định. Bộ kiểm tra trong chương trình làm theo mô tả trong đề nhưng không phải checker chính thức.
- Hình tròn chỉ được đặt như mảnh đơn, không tham gia ghép cụm.
- Chưa xếp hoàn toàn theo hình thật bằng No-Fit Polygon, nên vẫn còn khoảng cách so với cận trên diện tích.

## Tài liệu tham khảo

1. Bennell, J. A., Oliveira, J. F. (2008). The geometry of nesting problems: a tutorial. European Journal of Operational Research, 184(2).
2. Burke, E. K., Hellier, R. S. R., Kendall, G., Whitwell, G. (2006). A new bottom-left-fill heuristic algorithm for the two-dimensional irregular packing problem. Operations Research, 54(3).
3. Jylänki, J. (2010). A Thousand Ways to Pack the Bin: a practical approach to two-dimensional rectangle bin packing.
4. Hart, J. C. (1996). Sphere tracing: a geometric method for the antialiased ray tracing of implicit surfaces. The Visual Computer, 12(10).
5. Toussaint, G. T. (1983). Solving geometric problems with the rotating calipers. Proceedings of IEEE MELECON.

(Nên đối chiếu lại thông tin trích dẫn trước khi dùng.)

## Nhóm thực hiện

[Tên nhóm, thành viên, khoa, trường]

## Giấy phép

[Chọn giấy phép, ví dụ MIT, hoặc xoá mục này]
