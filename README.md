# Xếp rập cắt vải – `solver.py`

Bộ giải bài toán xếp rập (nesting) trên tấm vải hình chữ nhật, chạy được trên Google Colab.
Đây là bản Python của trang web `index.html` (Xếp rập cắt vải – Offline), dùng cùng thuật toán.

**Mục tiêu:** xếp được **nhiều bộ rập nhất** trên tấm vải `L × W` (mm), trong đó:

- Mỗi bộ gồm đủ các loại mảnh với đúng số lượng `quantity`.
- Mảnh chỉ được **xoay và dời** (không lật gương, không biến dạng).
- Khe giữa hai mảnh bất kỳ phải **≥ 1 mm**.
- Mọi mảnh nằm trọn trong tấm vải.

---

## 1. Chạy trên Google Colab

### Bước 1: Upload file
Mở panel **Files** (biểu tượng thư mục bên trái) và upload hai file:

- `solver.py`
- file đề bài, ví dụ `set_000000.json`

> **Lưu ý tên file:** nếu file bị đổi thành `solver (5).py` (có khoảng trắng và dấu ngoặc), bash sẽ báo
> `syntax error near unexpected token '('`. Hãy đổi tên lại:
> ```
> !mv "solver (5).py" solver.py
> ```

### Bước 2: Chạy
Tạo một cell mới và chạy:

```
!python solver.py set_000000.json --time 100
```

Chạy xong sẽ có file `output.json` trong panel Files (bấm nút refresh nếu chưa thấy).

### Bước 3: Tải kết quả về
Bấm chuột phải vào `output.json` → **Download**, hoặc chạy:

```python
from google.colab import files
files.download("output.json")
```

### Cách khác: `%run`
```
%run solver.py
```
Hộp thoại upload sẽ hiện ra để chọn file đề, và `output.json` được tự động tải về khi chạy xong.

---

## 2. Tham số dòng lệnh

| Tham số | Mặc định | Ý nghĩa |
|---|---|---|
| `input` | tự tìm `input.json` | File đề bài `.json` |
| `-o`, `--output` | `output.json` | File kết quả |
| `--gap` | `1.001` | Khe giữa các mảnh (mm). Luôn được nâng lên tối thiểu 1 |
| `--margin` | `0.001` | Lề mép vải (mm) |
| `--time` | `100` | Thời gian tối ưu tối đa (giây), bị chặn ở 105 |

Ví dụ:

```
!python solver.py set_000000.json --time 60 --gap 1.002 -o ketqua.json
```

Mặc định khe là 1,001 mm và lề là 0,001 mm để dư một chút so với sai số tính toán (ε = 1e-6).

---

## 3. Định dạng file

### Đề bài (input)

```json
{
  "L": 2400,
  "W": 1200,
  "pieces": [
    { "id": "A", "quantity": 2, "vertices": [[0,0],[300,0],[220,120],[40,120]] },
    { "id": "C", "quantity": 3, "radius": 40 }
  ]
}
```

- `L`, `W`: kích thước tấm vải (mm).
- Mỗi mảnh có `id`, `quantity` (mặc định 1) và **một trong hai**:
  - `vertices`: danh sách đỉnh của đa giác (ít nhất 3 đỉnh),
  - `radius`: bán kính hình tròn.

### Kết quả (output)

```json
{
  "placements": [
    { "set_id": 1, "piece_id": "A", "vertices": [[10.0, 10.0], [310.0, 10.0], [230.0, 130.0], [50.0, 130.0]] },
    { "set_id": 1, "piece_id": "C", "center": [500.0, 60.0] }
  ]
}
```

- `piece_id` là đúng `id` của loại mảnh (không thêm hậu tố).
- Mảnh đa giác có `vertices` (cùng số đỉnh và thứ tự như đề), hình tròn có `center`.

---

## 4. Thuật toán

1. **Xếp nhanh theo kệ** làm phương án dự phòng.
2. **Xoay theo cạnh dài, ghép đôi và ghép cụm** các mảnh bù nhau (trượt mảnh vào sát nhau đến đúng khe).
3. **MaxRects** kết hợp tìm nhị phân để biết xếp được tối đa bao nhiêu bộ.
4. **Lấp chỗ trống bằng hình học thật:** dồn mảnh về góc dưới trái, rồi nhét thêm nguyên một bộ vào chỗ trống, lặp lại đến khi hết chỗ hoặc hết giờ.
5. **Thử xáo trộn ngẫu nhiên** để tìm thêm bộ. Dừng sớm nếu chạm cận trên lý thuyết hoặc nếu khoảng 1/3 thời gian không tìm thêm được bộ nào.
6. **Kiểm tra lại toàn bộ** bằng hình học vector. Nếu bố cục tối ưu có vi phạm, tự quay về bản xếp nhanh.

Cận trên lý thuyết = `floor(L × W ÷ diện tích một bộ)`.

---

## 5. Đọc kết quả in ra

```
Số bộ nộp: 20  (xếp nhanh: 13, cận trên lý thuyết: 23)
Số bộ hợp lệ theo bộ kiểm tra: 20   |   vi phạm: 0
Khe nhỏ nhất đo được: 1.0010 mm (yêu cầu >= 1)
Vải thừa WA = ...   |   tỉ lệ dùng vải = ...%
```

- **Số bộ nộp** là số bộ trong `output.json`.
- **Vi phạm** phải bằng 0. Các loại vi phạm: `gap` (khe < 1 mm), `outside` (ra ngoài vải), `shape` (sai hình dạng), `set` (thiếu hoặc dư mảnh), `id` (tên mảnh lạ).
- **WA** là diện tích vải thừa, càng nhỏ càng tốt.

Bộ kiểm tra trong `solver.py` do mình viết theo mô tả của đề. Kết quả chính thức vẫn do checker của ban tổ chức quyết định.

---

## 6. Mẹo để ra nhiều bộ hơn

- Tăng `--time`. Mặc định bị chặn ở 105 giây (khớp giới hạn 2 phút của đề). Nếu không bị giới hạn thời gian, sửa dòng `budget = min(105.0, max(2.0, budget))` trong hàm `run()`.
- Python chậm hơn JavaScript, nên cùng thời gian có thể ra ít bộ hơn bản web. Có thể chạy cả hai rồi nộp bản tốt hơn. Trang web có mục **"Đã có output.json từ Colab?"** để nạp `output.json` vào xem và kiểm tra.
- Chạy lại nhiều lần với `--gap` hoặc `--margin` khác nhau (ví dụ `--gap 1.0005`) nếu muốn sát giới hạn hơn. Cách này có rủi ro vì sai số làm tròn.

---

## 7. Xử lý lỗi thường gặp

| Hiện tượng | Nguyên nhân và cách xử lý |
|---|---|
| `syntax error near unexpected token '('` | Tên file có dấu ngoặc hoặc khoảng trắng. Đổi tên thành `solver.py` hoặc bọc tên trong dấu nháy kép |
| `Không thấy file đề bài` | Sai tên file (ví dụ gõ dư `.json.json`) hoặc chưa upload. Kiểm tra lại panel Files |
| `Không đọc được đề bài` | File JSON thiếu `L`, `W`, `pieces`, hoặc mảnh thiếu `vertices` / `radius` |
| Kết quả bằng bản xếp nhanh | Bố cục tối ưu không hơn bản xếp nhanh, hoặc có vi phạm khi kiểm tra. Thử tăng `--time` |

---

## 8. Yêu cầu

Python 3 với `numpy`, `shapely`, `scipy`, `pillow`. Colab đã có sẵn. Nếu thiếu, `solver.py` tự cài bằng `pip`.
